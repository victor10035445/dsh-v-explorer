/**
 * bookmarks-tab.jsx — 官方右侧栏「书签」页型（specs/bookmarks-tab）。
 *
 * 注册面：{id, kind:"bookmarks", priority:"extension"} + guide 顺序 20（排在
 * files 10 之后）；体挂 sidebar.right.pane.tab，title 挂 ...title 座。
 * ≥2 个页型时默认页为 Guide——官方规则，已接受（proposal）。
 *
 * 行为：会话作用域书签列表（bookmarkRepo，与官方树行的 contextMenus 贡献共享）；
 * 每个书签是子树的虚拟根，懒加载与展开状态按 absPath 独立；文件书签点击
 * openResource 进官方预览；目录书签点击展开；失效书签保留并删除线标记
 * （exists:false，重验即自动摘标）。
 * 行级右键：经官方全局注入的 `useContextMenu`/`getTriggerProps` 接入共享菜单
 * （file/directory 目标，动作由 context-menu-actions.mjs 贡献提供）；若注入面
 * 不可达（旧宿主 / 非官方 slot 作用域），按规格降级为仅含「移除书签」的极简
 * 自绘菜单（复挂到 shell.overlay 的 uiBus 框选菜单宿主）。
 * 变更同步（书签专用 changes-sync 编排；官方 files 树自带刷新不参与）：ready/change 帧
 * → absent 立即摘除 + 500ms 去抖（重验书签集 /bookmarks + 静默重拉全部展开的
 * 书签子目录层——盘面更新原位呈现，不闪 loading）；focus/可见性过渡/tab 显隐
 * 兜底直连；展开命中缓存层时静默重拉（收起期间的变更不滞留）。
 */
import { useEffect, useSyncExternalStore, useRef } from "react";
import { bookmarkRepo } from "./bookmark-repo.mjs";
import { services } from "./services.mjs";
import { fileAddressFor, joinWorkspacePath, workspaceLocation } from "./workspace-path.mjs";
import { relFromAbs } from "./tree-utils.mjs";
import { BOOKMARKS_TAB_ID, bookmarksTabDefinition } from "./tab-definitions.mjs";
import { createChangeSync, pruneAbsentEntry } from "./changes-sync.mjs";
import { uiBus } from "./ui-bus.jsx";

export { BOOKMARKS_TAB_ID, bookmarksTabDefinition };

/** guide 条目图标：React 组件（官方同形态）。 */
export function GuideBookmarkGlyph({ size, className }) {
  return (
    <span
      className={className}
      style={{ display: "inline-flex", width: size, height: size }}
      dangerouslySetInnerHTML={{ __html: bookmarkGlyph() }}
    />
  );
}

/* 展开状态/子目录层级：模块级按 tabId 存活（tab 关闭 signal abort 即丢弃）。 */
const bmModels = new Map();

function bmModelFor(tabId, signal) {
  let model = bmModels.get(tabId);
  if (model) return model;
  model = { levels: new Map(), expanded: new Set(), version: 0, listeners: new Set() };
  bmModels.set(tabId, model);
  signal.addEventListener(
    "abort",
    () => {
      bmModels.delete(tabId);
    },
    { once: true }
  );
  return model;
}

function bmBump(model) {
  model.version += 1;
  for (const listener of [...model.listeners]) {
    try {
      listener();
    } catch {
      /* 单订阅者异常不拖垮 */
    }
  }
}

/** 书签根字形（本地一份，避免跨模块导出展示细节）。 */
function bookmarkGlyph() {
  return '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4 2.8h8a.8.8 0 0 1 .8.8v10.1L8 10.9l-4.8 2.8V3.6a.8.8 0 0 1 .8-.8z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>';
}

export function BookmarksTabBody({ useTabInfo, sessionId, useSessions, t, useContextMenu }) {
  const { tab } = useTabInfo();
  const cwd = typeof useSessions === "function" ? useSessions((sessions) => sessions.byId[sessionId]?.cwd) : undefined;
  const model = bmModelFor(tab.id, tab.signal);
  useSyncExternalStore(
    (listener) => {
      model.listeners.add(listener);
      return () => model.listeners.delete(listener);
    },
    () => model.version,
    () => model.version
  );
  /* 书签列表（会话作用域；identity 稳定，仅在变化时更新）。 */
  const bookmarks = useSyncExternalStore(bookmarkRepo.subscribe, () => bookmarkRepo.getSnapshot(sessionId), () => bookmarkRepo.getSnapshot(sessionId));
  /* 官方共享菜单手势（provideRoot 注入 GlobalStandardProps；slot 组件自动获得）。 */
  const menuBindings = typeof useContextMenu === "function" ? useContextMenu() : undefined;
  const getTriggerProps = menuBindings?.getTriggerProps;
  const generationsRef = useRef(new Map());
  const visible = tab.visible !== false;
  const active = sessionId !== undefined && visible;
  const refreshTickRef = useRef(null);

  const loadDir = (abs, silent = false) => {
    if (!active || cwd === undefined || cwd === null) return;
    const generations = generationsRef.current;
    const generation = (generations.get(abs) ?? 0) + 1;
    generations.set(abs, generation);
    if (!silent || !model.levels.has(abs)) {
      model.levels.set(abs, { status: "loading" });
      bmBump(model);
    }
    services.ctxRef.current?.remote?.workspaceFiles
      ?.list(sessionId, workspaceLocation(abs), tab.signal)
      .then((result) => {
        if (generations.get(abs) !== generation) return;
        if (result?.ok) {
          const entries = (result.value?.entries ?? [])
            .map((entry) => ({ name: entry.name, type: entry.type, abs: `${abs.replace(/[/\\]+$/, "")}/${entry.name}` }))
            .sort((a, b) => (a.type !== b.type ? (a.type === "directory" ? -1 : 1) : String(a.name).localeCompare(String(b.name), undefined, { numeric: true, sensitivity: "base" })));
          model.levels.set(abs, { status: "ok", entries, truncated: !!result.value?.truncated });
        } else {
          model.levels.set(abs, { status: "error", failure: result?.error ?? { code: "unknown", message: "unknown" } });
        }
        bmBump(model);
      })
      .catch((error) => {
        if (generations.get(abs) !== generation) return;
        model.levels.set(abs, { status: "error", failure: { code: "unknown", message: String(error?.message || error) } });
        bmBump(model);
      });
  };

  /** 静默重拉全部展开的书签子目录层（变更流去抖后与可见性兜底共用）——
   *  书签子树来源与文件目录相同，盘面更新 MUST 与文件树同步呈现。 */
  const refreshExpanded = () => {
    if (!active) return;
    for (const abs of model.expanded) loadDir(abs, true);
  };
  refreshTickRef.current = refreshExpanded;

  /* 挂载/可见 → 拉书签（含 exists/isDir 重验）。 */
  useEffect(() => {
    if (!active) return undefined;
    bookmarkRepo.refresh(services.ctxRef.current, sessionId);
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        bookmarkRepo.refresh(services.ctxRef.current, sessionId);
        refreshTickRef.current?.();
      }
    };
    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("focus", onVisible);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [sessionId, visible, cwd]);

  /* 变更流：ready/change → absent 立即摘除 + 500ms 去抖（重验书签集 + 静默重拉
     全部展开的书签子目录层；书签专用编排）。 */
  useEffect(() => {
    if (!active || !services.hub) return undefined;
    const sync = createChangeSync({
      follow: services.hub.follow,
      sessionId,
      onAbsent: (absolutePath) => {
        if (pruneAbsentEntry(model.levels, absolutePath)) bmBump(model);
      },
      onRefresh: () => {
        bookmarkRepo.refresh(services.ctxRef.current, sessionId);
        refreshExpanded();
      }
    });
    return () => sync.dispose();
    /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, [sessionId, visible, cwd]);

  /* 展开目录流发布：把书签子树当前展开集合按 owner 发布给 hub（根 watch 不
     递归，hub 以「根流 + 展开目录流」聚合）；可见性随 active 同步，收起/隐藏
     即时收缩目录流；model.version 每次 bump 都带最新集合重发（等价集合 no-op）。 */
  useEffect(() => {
    if (!services.hub || typeof services.hub.setExpandedDirs !== "function" || sessionId === undefined) return;
    services.hub.setExpandedDirs(sessionId, `${tab.id}:bookmarks`, active ? [...model.expanded] : []);
    /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, [sessionId, tab.id, active, model.version]);
  useEffect(() => {
    if (!services.hub || typeof services.hub.setExpandedDirs !== "function" || sessionId === undefined) return undefined;
    const owner = `${tab.id}:bookmarks`;
    return () => services.hub.setExpandedDirs(sessionId, owner, []);
    /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, [sessionId, tab.id]);

  /* tab 显隐过渡：隐藏→可见补刷一次（收起期间错过的变更）。 */
  useEffect(() => {
    if (visible) refreshTickRef.current?.();
    /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, [visible]);

  const toggleDir = (abs) => {
    if (model.expanded.has(abs)) {
      model.expanded.delete(abs);
      bmBump(model);
      return;
    }
    model.expanded.add(abs);
    bmBump(model);
    /* 无层走 loading 首拉；命中缓存层则静默重拉——收起期间的变更不滞留，
       缓存内容原位刷新（silent 对无层与有层分别自然落到两种形态）。 */
    loadDir(abs, true);
  };

  const openFile = (abs) => {
    try {
      tab.actions?.openResource(fileAddressFor(sessionId, cwd, abs));
    } catch {
      /* 地址无效不冒泡 */
    }
  };

  /**
   * 行的官方共享菜单手势：原始 rel 路径 + file/directory 目标。
   * provideRoot 不可达时降级：仅已收藏行提供「移除书签」极简自绘菜单。
   */
  const triggerPropsFor = (rel, isDir, bookmarked) => {
    if (typeof getTriggerProps === "function") {
      try {
        return getTriggerProps({ kind: isDir ? "directory" : "file", value: { sessionId, path: rel } });
      } catch {
        return {};
      }
    }
    if (!bookmarked) return {};
    return {
      tabIndex: 0,
      onContextMenu: (e) => {
        e.preventDefault();
        uiBus.openSelectionMenu({
          x: e.clientX,
          y: e.clientY,
          items: [
            {
              label: t("menu.removeBookmark"),
              onClick: () => services.actions?.toggleBookmark(sessionId, rel, true)
            }
          ]
        });
      }
    };
  };

  const list = bookmarks ?? [];
  const error = bookmarkRepo.errorOf(sessionId);

  return (
    <div className="dve-paneBody">
      <div className="dve-paneHead">
        <span className="dve-panePath">{t("bm.title")}</span>
        <span className="dve-bmCount">{list.length}</span>
      </div>
      <div className="dve-tree">
        {list.length === 0 ? (
          <div className="dve-muted dve-pad">{error ? t("bm.errLoad") + ": " + error : t("bm.empty")}</div>
        ) : (
          <ul className="dve-level">
            {list.map((bookmark) => (
              <BookmarkRootRow
                key={bookmark.path}
                bookmark={bookmark}
                cwd={cwd}
                model={model}
                sessionId={sessionId}
                t={t}
                onToggle={toggleDir}
                onOpen={openFile}
                triggerPropsFor={triggerPropsFor}
                loadDir={loadDir}
              />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/** 书签根行（虚拟子树根）：失效保留 + 删除线；目录可展开；文件点击进预览。 */
function BookmarkRootRow({ bookmark, cwd, model, sessionId, t, onToggle, onOpen, triggerPropsFor, loadDir }) {
  const abs = joinWorkspacePath(cwd, bookmark.path);
  const isDir = bookmark.isDir === true;
  const invalid = bookmark.exists === false;
  const open = isDir && model.expanded.has(abs);
  const childLevel = isDir && open ? model.levels.get(abs) : null;
  const triggerProps = triggerPropsFor(bookmark.path, isDir, bookmarkRepo.has(sessionId, bookmark.path));
  return (
    <li className="dve-rowWrap">
      <div
        className={"dve-row" + (invalid ? " dve-rowInvalid" : "")}
        style={{ paddingLeft: 8 }}
        onClick={() => (invalid ? undefined : isDir ? onToggle(abs) : onOpen(abs))}
        {...triggerProps}
        title={bookmark.path}
      >
        <span className="dve-caret">{isDir ? <span className="dve-glyph" dangerouslySetInnerHTML={{ __html: filesCaret(open) }} /> : null}</span>
        <span className="dve-glyph" dangerouslySetInnerHTML={{ __html: bookmarkGlyph() }} />
        <span className="dve-rowName">{bookmark.path}</span>
        {invalid && <span className="dve-badge">{t("bm.gone")}</span>}
      </div>
      {isDir && open && (
        <BookmarkChildLevel model={model} level={childLevel} abs={abs} depth={1} t={t} sessionId={sessionId} onToggle={onToggle} onOpen={onOpen} triggerPropsFor={triggerPropsFor} cwd={cwd} />
      )}
    </li>
  );
}

function BookmarkChildLevel({ model, level, abs, depth, t, sessionId, onToggle, onOpen, triggerPropsFor, cwd }) {
  if (!level || level.status === "loading") {
    return (
      <div className="dve-muted dve-pad" style={{ paddingLeft: 8 + depth * 16 }}>
        {t("files.loading")}
      </div>
    );
  }
  if (level.status === "error") {
    return (
      <div className="dve-muted dve-pad" style={{ paddingLeft: 8 + depth * 16 }}>
        {failureLine(t, level.failure)}
      </div>
    );
  }
  if (level.entries.length === 0) {
    return (
      <div className="dve-muted dve-pad" style={{ paddingLeft: 8 + depth * 16 }}>
        {t("files.empty")}
      </div>
    );
  }
  return (
    <ul className="dve-level">
      {level.entries.map((entry) => {
        const isDir = entry.type === "directory";
        const open = isDir && model.expanded.has(entry.abs);
        const rel = relFromAbs(cwd, entry.abs);
        const triggerProps = triggerPropsFor(rel, isDir, bookmarkRepo.has(sessionId, rel));
        return (
          <li className="dve-rowWrap" key={entry.abs}>
            <div
              className="dve-row"
              style={{ paddingLeft: 8 + depth * 16 }}
              onClick={() => (isDir ? onToggle(entry.abs) : onOpen(entry.abs))}
              {...triggerProps}
              title={rel}
            >
              <span className="dve-caret">{isDir ? <span className="dve-glyph" dangerouslySetInnerHTML={{ __html: filesCaret(open) }} /> : null}</span>
              <span className="dve-glyph" dangerouslySetInnerHTML={{ __html: filesFile() }} />
              <span className="dve-rowName">{entry.name}</span>
            </div>
            {isDir && open && (
              <BookmarkChildLevel model={model} level={model.levels.get(entry.abs)} abs={entry.abs} depth={depth + 1} t={t} sessionId={sessionId} onToggle={onToggle} onOpen={onOpen} triggerPropsFor={triggerPropsFor} cwd={cwd} />
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** 子层目录/文件符。 */
function filesCaret(open) {
  return '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="' + (open ? "M5 4l4.5 4L5 12" : "M4.5 6.2L8.5 10l4-3.8") + '" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>';
}

function filesFile() {
  return '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4 2.2h5.2L12.8 6v7.8a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M9.2 2.4V6h3.4" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>';
}

/** 失败行文案（对齐官方失败码语义；书签子树读取错误用）。 */
export function failureLine(t, failure) {
  switch (failure?.code) {
    case "workspace-file/not-found":
      return t("files.errNotFound");
    case "workspace-file/outside-workspace":
      return t("files.errOutside");
    case "workspace-file/not-directory":
      return t("files.errNotDir");
    default:
      return t("files.errUnavailable").replace("{message}", String(failure?.message ?? ""));
  }
}
