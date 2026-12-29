/**
 * context-menu-actions.mjs — 官方共享右键菜单的插件贡献（specs/files-explorer）。
 *
 * ── 目标值与接线（1.1 实证，0.4.0-rc.1 安装树）──────────────────────────────
 * `dsh-client-ui-context-menu/src/client/types.ts`：
 *   ContextMenuTargetMap['file']      = { sessionId, path, hostId?, line?, paneId? }
 *   ContextMenuTargetMap['directory'] = { sessionId, path, hostId? }
 * 注册面：`ctx.contextMenus.register({ id, target, order, observe?, resolve })`
 *   （同一 target 内 id 必须唯一；resolve 返回稳定 id 的 MenuAction[]）。
 *
 * ── desktopFiles 官方接线（1.1 实证，0.4.0-rc.1 安装树）──────────────────────
 * 服务键：Cordis 客户端 inject 声明 `remote:desktopFiles`，运行时经
 *   `ctx.remote.desktopFiles` 访问 Remote 命名空间；它与 `remote:workspaceFiles`
 *   同属 `@deepseek-ai/dsh-api-workspace-files`，package.json 的
 *   dsh.client.inject 已有该包裸名到达声明，不新增裸包名或动态工厂要求。
 * 调用形态（官方 `ui-open-in-app/src/client/index.ts`、`open-path.ts` 消费实证）：
 *   - `await ctx.remote.desktopFiles.canOpen()` → `RemoteResult<boolean>`；仅
 *     `ok === true && value === true` 视为桌面可用，调用失败/不可用均按 false 降级。
 *   - `await ctx.remote.desktopFiles.open({ path, action: 'reveal' })`（文件/目录目标均传
 *     绝对 Host 路径；`action` 缺省时按 OS 文件类型关联打开）→
 *     `RemoteResult<{ opened: true }>`。Host 侧 `desktop-files.ts` 负责路径映射校验。
 * 失败提示：动作 `run` 在 `ok !== true` 或 carrier 抛错时 reject，由官方 contextMenus
 *   registry 捕获并展示该条目的 `failureLabel`；resolve 阶段 canOpen 失败不抛错。
 * 目标路径形态（官方消费方实测）：
 *   - `dsh-client-ui-sidebar-files/src/client/FileNavigator.tsx:391`：树行传
 *     **工作区相对路径**（entry.path）；
 *   - `FilesBody.tsx:89`：页面头部的根目录触发传**会话 cwd 绝对路径**；
 *   - `dsh-client-ui-reference/src/client/context-menu.ts` 只注册 `target: 'file'`
 *     的「添加到对话」；`FileReference.tsx` 的引用 chip 传绝对路径。
 * 因此本模块统一把目标归一成「工作区相对路径」：相对输入保留词法形态，绝对
 * 输入经会话 cwd（sessions.list 快照 → sessions.binding 兜底）剥成 rel。目录
 * 根的 rel 为空串：不提供书签与插入（宿主书签 400、空 mention 无意义）。
 *
 * 动作集：
 *   file      — 打开所在目录 / 复制路径 / 按系统关联打开（html 族）/ 启动（bat·cmd）/
 *               加入或移除书签（隐藏段不提供）。**不提供**纯文件插入（官方
 *               reference.file「添加到对话」已覆盖）。
 *   directory — 打开所在目录 / 复制路径 / 插入到会话（文件夹 @rel/ mention，经
 *               input-facade 写通道；不可达降级复制）/ 加入或移除书签（隐藏段
 *               不提供）。
 * 书签集合经 `observe` 声明（bookmarkRepo 快照 observable）：增删后同一目标
 * 自动重解析，条目在「加入书签 ↔ 移除书签」间翻转。图标经 `contextMenu.icon`
 * slot 按 key 注册（见 menu-icons.jsx）。
 */
import { apiPost, copyText } from "./api.mjs";
import { bookmarkRepo } from "./bookmark-repo.mjs";
import { appendToDraft, ctxRef, formatFolderMention } from "./input-facade.mjs";
import { sessionCwdOf } from "./session-cwd.mjs";
import { hasHiddenSegment, relFromAbs, rowKinds } from "./tree-utils.mjs";

/** 两笔贡献在各自 target 族内的稳定 id（同 plugin 前缀，不同 target）。 */
export const CONTEXT_MENU_IDS = Object.freeze({
  file: "dsh-v-explorer.file",
  directory: "dsh-v-explorer.directory"
});

/** 动作图标 key（contextMenu.icon keyed slot；随插件卸载移除）。 */
export const MENU_ICON_KEYS = Object.freeze({
  openDir: "dsh-v-explorer.menu.openDir",
  copyPath: "dsh-v-explorer.menu.copyPath",
  insertRef: "dsh-v-explorer.menu.insertRef",
  browse: "dsh-v-explorer.menu.browse",
  launch: "dsh-v-explorer.menu.launch",
  addBookmark: "dsh-v-explorer.menu.addBookmark",
  removeBookmark: "dsh-v-explorer.menu.removeBookmark"
});

/** 贡献排序：排在官方 reference（order 300）之前。 */
export const CONTEXT_MENU_ORDER = 200;

/** 路径是否 Windows 盘符 / POSIX / UNC 绝对形态（与 workspace-path 同判据）。 */
function isAbsolutePath(value) {
  return value.startsWith("/") || /^[A-Za-z]:\//.test(value) || value.startsWith("//");
}

/** 归一化 cwd 根：保留 POSIX 根 `/` 与 Windows 盘符根 `C:/`，其余去尾斜杠。 */
function normalizeRoot(value) {
  const normalized = String(value ?? "").replace(/\\/g, "/");
  if (normalized === "/") return "/";
  if (/^[A-Za-z]:\/+$/.test(normalized)) return normalized.slice(0, 3);
  return normalized.replace(/\/+$/, "");
}

/** cwd（绝对根）+ 相对路径 → Host 绝对路径（统一 `/` 分隔）。 */
function joinHostPath(root, rel) {
  if (!root) return undefined;
  if (!rel) return root;
  return root.endsWith("/") ? root + rel : root + "/" + rel;
}

/**
 * 解析会话 cwd：优先 sessions.list 快照（与 changes-hub 同源），缺席时回退
 * 官方 0.4.0 的 sessions.binding(sessionId).session（执行工作目录 / header）。
 */
export function resolveSessionCwd(ctx, sessionId) {
  const fromList = sessionCwdOf(ctx, sessionId);
  if (typeof fromList === "string" && fromList !== "") return fromList;
  try {
    const binding = ctx?.sessions?.binding?.(sessionId);
    const session = binding?.session;
    const snapshot = session?.getSnapshot?.();
    const cwd =
      snapshot?.header?.cwd ??
      snapshot?.cwd ??
      (typeof session?.executionWorkingDirectory === "function" ? session.executionWorkingDirectory() : undefined) ??
      (typeof session?.workingDirectory === "function" ? session.workingDirectory() : undefined);
    return typeof cwd === "string" && cwd !== "" ? cwd : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 把官方 target.value 归一为动作层形态。
 * @param {'file'|'directory'} kind - contribution target 族
 * @param {{sessionId?: string, path?: string, hostId?: string}} value - target.value
 * @param {string} [cwd] - 会话工作目录（绝对目标剥 rel 用）
 * @returns {{kind, sessionId, path: string, rawPath: string, absolutePath?: string, cwd?: string, hostId?: string,
 *            isDir: boolean, hidden: boolean, relative: boolean, kinds: {html: boolean, batch: boolean}}}
 */
export function resolveMenuTarget(kind, value, cwd) {
  const target = value ?? {};
  const rawPath = String(target.path ?? "").replace(/\\/g, "/");
  const root = normalizeRoot(cwd);
  let path = rawPath;
  if (isAbsolutePath(rawPath)) path = relFromAbs(root || undefined, rawPath);
  path = path.replace(/^\.\/+/, "").replace(/\/+$/, "");
  if (path === ".") path = "";
  const absolutePath = isAbsolutePath(rawPath) ? rawPath : joinHostPath(root, path);
  return {
    kind,
    sessionId: target.sessionId,
    path,
    rawPath,
    absolutePath,
    cwd: root === "" ? undefined : root,
    hostId: target.hostId,
    isDir: kind === "directory",
    hidden: path !== "" && hasHiddenSegment(path),
    relative: path !== "" && !isAbsolutePath(path),
    kinds: rowKinds(path)
  };
}

/**
 * 组装某个目标的共享菜单动作（纯函数，node 可直接测）。
 * @param {'file'|'directory'} kind
 * @param {ReturnType<typeof resolveMenuTarget>} resolved
 * @param {{t: Function, bookmarked: boolean, actions: object, desktopAvailable?: boolean}} state
 * @returns {Array<{id, label, icon: {key: string}, failureLabel: string, run: Function}>}
 */
export function buildMenuActions(kind, resolved, { t, bookmarked, actions, desktopAvailable = false }) {
  const { sessionId, path: rel, rawPath, absolutePath, kinds, hidden, relative } = resolved;
  const targetPath = rel === "" ? rawPath : rel;
  /* 两条官方打开动作只在桌面可用且能解析出绝对 Host 路径时产出；无原生适配器
     （canOpen false / 远端宿主 / 查询失败）或路径无法绝对化时整体隐藏。 */
  const desktopPath = desktopAvailable === true && typeof absolutePath === "string" && absolutePath !== "" ? absolutePath : null;
  const items = [];
  const add = (id, label, iconKey, run) => {
    items.push({
      id,
      label,
      icon: { key: iconKey },
      failureLabel: t("ex.toastFail"),
      run
    });
  };

  if (desktopPath !== null) add("openDir", t("menu.openDir"), MENU_ICON_KEYS.openDir, () => actions.openDir(desktopPath));
  add("copyPath", t("menu.copyPath"), MENU_ICON_KEYS.copyPath, () => actions.copyPath(targetPath));
  if (kind === "directory") {
    /* 根目录（rel 为空）不能写成合法的相对 mention，不提供插入条目。 */
    if (rel !== "") {
      add("insertToChat", t("menu.insertRef"), MENU_ICON_KEYS.insertRef, () => actions.insertFolderRef(sessionId, rel));
    }
  } else {
    if (kinds.html && desktopPath !== null) add("browse", t("menu.browse"), MENU_ICON_KEYS.browse, () => actions.browseHtml(desktopPath));
    if (kinds.batch) add("launch", t("menu.launch"), MENU_ICON_KEYS.launch, () => actions.launch(sessionId, rel));
  }
  /* 隐藏段（任一段以 . 开头）与根/工作区外绝对路径不提供书签：宿主书签路由
     对这些路径一律 400（与 bookmark-storage 规则一致）。 */
  if (rel !== "" && relative && !hidden) {
    add(
      "bookmark",
      bookmarked ? t("menu.removeBookmark") : t("menu.addBookmark"),
      bookmarked ? MENU_ICON_KEYS.removeBookmark : MENU_ICON_KEYS.addBookmark,
      () => actions.toggleBookmark(sessionId, rel, bookmarked)
    );
  }
  return items;
}

/** bookmarkRepo 的 ObservableSnapshot 适配（observe 数据源：书签增删重解析）。 */
export function bookmarkObservable(sessionId) {
  return {
    subscribe(listener) {
      return bookmarkRepo.subscribe(() => listener());
    },
    getSnapshot() {
      return bookmarkRepo.getSnapshot(sessionId);
    }
  };
}

/** `tools/build.bat` → `build.bat`（toast 文案里的脚本名）。 */
function baseName(rel) {
  return String(rel ?? "").split(/[\\/]/).filter(Boolean).pop() ?? "";
}

/**
 * 查官方 desktopFiles 可用性（resolve 生命周期内现查，不缓存）。RemoteResult
 * `{ok,value}` 与测试/降级面直接 boolean 均可识别；查询抛错按不可用降级。
 */
export async function desktopCanOpen(remote) {
  if (!remote || typeof remote.canOpen !== "function") return false;
  try {
    const result = await remote.canOpen();
    return result === true || (result?.ok === true && result.value === true);
  } catch {
    return false;
  }
}

/** 取出 RemoteResult 的错误文案，供动作 reject 的原因保留（最终展示用 failureLabel）。 */
function desktopFailureMessage(result) {
  const error = result?.error;
  if (typeof error === "string") return error;
  return error?.message || error?.code || "desktop open failed";
}

/** 经官方 desktopFiles.open 打开/定位绝对 Host 路径；非 ok 或 carrier 抛错均 reject。 */
async function requestDesktopOpen(getRemote, absPath, action) {
  if (typeof absPath !== "string" || absPath === "") throw new Error("absolute Host path is required");
  const remote = getRemote();
  if (!remote || typeof remote.open !== "function") throw new Error("desktopFiles Remote unavailable");
  const request = action === "reveal" ? { path: absPath, action: "reveal" } : { path: absPath };
  const result = await remote.open(request);
  if (result?.ok === true && result?.value?.opened === true) return;
  throw new Error(desktopFailureMessage(result));
}

/**
 * 动作层：官方 desktopFiles + 插件宿主路由（launch）+ composer facade + 书签仓库。
 * 打开类动作失败时 reject，由官方 contextMenus registry 展示 failureLabel；其余
 * 动作沿用插件提示通道，失败不抛未捕获异常。
 * @param {(key: string) => string} t - locale 绑定函数
 * @param {(text: string, success?: boolean) => void} [notify] - 官方 contextMenus.notify
 *        适配（缺席时由调用方回退到 uiBus toast）
 * @param {object} [deps] - 测试注入点（apiPost / copyText / getCtx / desktopFiles / bookmarkRepo / appendToDraft）
 */
export function createMenuActions(t, notify = () => {}, deps = {}) {
  const post = deps.apiPost ?? apiPost;
  const copy = deps.copyText ?? copyText;
  const getCtx = deps.getCtx ?? (() => ctxRef.current);
  const getDesktopFiles = () => {
    if (typeof deps.desktopFiles === "function") return deps.desktopFiles();
    if (deps.desktopFiles) return deps.desktopFiles;
    return getCtx()?.remote?.desktopFiles;
  };
  const repo = deps.bookmarkRepo ?? bookmarkRepo;
  const append = deps.appendToDraft ?? appendToDraft;
  const notifySafe = (text, ok) => {
    try {
      notify(text, ok === true);
    } catch {
      /* 提示通道失败不影响动作结果 */
    }
  };
  const notifyFail = (error) => notifySafe(t("ex.toastFail") + (error ? ": " + String(error?.message || error) : ""), false);

  return {
    /** 经官方 desktopFiles reveal 定位绝对 Host 路径（文件选中文件，目录选中该目录）。 */
    async openDir(absPath) {
      await requestDesktopOpen(getDesktopFiles, absPath, "reveal");
      return true;
    },
    /** 复制 rel 路径。 */
    async copyPath(rel) {
      const ok = await copy(rel);
      notifySafe(ok ? t("ex.toastCopied") : t("ex.toastFail"), ok);
      return ok;
    },
    /**
     * 把文件夹 mention 写进当前会话 composer 草稿落尾（facade 不可达退化为复制）。
     * mention 形态与官方 @ 菜单的文件夹引用一致：`@<rel>/`；含空白路径为闭合
     * 引号形态 `@"<rel>/"`（官方 completed chip 序列化）。
     */
    async insertFolderRef(sessionId, rel) {
      const token = formatFolderMention(rel);
      if (token === null) {
        notifyFail(new Error("invalid folder path"));
        return false;
      }
      if (append(getCtx(), sessionId, token)) {
        notifySafe(t("ex.toastRefInserted"), true);
        return true;
      }
      const ok = await copy(token);
      notifySafe(ok ? t("ex.toastRefCopied") : t("ex.toastFail"), ok);
      return ok;
    },
    /** 经官方 desktopFiles 按 OS 文件关联打开绝对 Host 路径（HTML 通常落默认浏览器）。 */
    async browseHtml(absPath) {
      await requestDesktopOpen(getDesktopFiles, absPath);
      return true;
    },
    /**
     * 以独立控制台窗口启动批处理脚本（宿主 `start` + 新窗口，cwd = 脚本目录）。
     * 成功措辞「已启动」而非「成功」——start 返回只代表窗口已发起，脚本自身
     * 成败不可知（design D5/R2）。失败沿用服务端原因原样呈现。
     */
    async launch(sessionId, rel) {
      try {
        await post("/launch", { sessionId, path: rel });
        notifySafe(t("ex.toastLaunched").replace("{name}", baseName(rel)), true);
        return true;
      } catch (error) {
        notifyFail(error);
        return false;
      }
    },
    /** 加入/移除书签（toggle，幂等）；失败报 toast 不假成功。 */
    async toggleBookmark(sessionId, rel, bookmarked) {
      try {
        if (bookmarked) await repo.remove(getCtx(), sessionId, rel);
        else await repo.add(getCtx(), sessionId, rel);
        return true;
      } catch (error) {
        notifyFail(error);
        return false;
      }
    }
  };
}

/**
 * 安装两笔 contextMenus 贡献与图标（client.jsx 在 apply 内调用；贡献挂
 * ctx.effect 生命周期，随插件卸载移除）。
 * @returns {{registered: boolean, ids?: string[]}}
 */
export function installContextMenuActions(ctx, { t, actions, icons }) {
  const menus = ctx?.contextMenus;
  if (!menus || typeof menus.register !== "function") return { registered: false };
  const registerContribution = (id, kind) => () =>
    menus.register({
      id,
      target: kind,
      order: CONTEXT_MENU_ORDER,
      observe: (target) => [bookmarkObservable(target?.sessionId)],
      resolve: async (target, signal) => {
        try {
          const resolved = resolveMenuTarget(kind, target, resolveSessionCwd(ctx, target?.sessionId));
          const desktopAvailable = await desktopCanOpen(ctx?.remote?.desktopFiles);
          if (signal?.aborted) return [];
          return buildMenuActions(kind, resolved, {
            t,
            bookmarked: bookmarkRepo.has(resolved.sessionId, resolved.path),
            actions,
            desktopAvailable
          });
        } catch {
          return [];
        }
      }
    });
  ctx.effect(registerContribution(CONTEXT_MENU_IDS.file, "file"), "dsh-v-explorer: file context menu");
  ctx.effect(registerContribution(CONTEXT_MENU_IDS.directory, "directory"), "dsh-v-explorer: directory context menu");

  if (icons && ctx.slots && typeof ctx.slots.inject === "function") {
    for (const [key, component] of Object.entries(icons)) {
      if (typeof component !== "function") continue;
      ctx.slots.inject("contextMenu.icon", () =>
        ctx.slots.register({ name: "contextMenu.icon", key }, component)
      );
    }
  }
  return { registered: true, ids: [CONTEXT_MENU_IDS.file, CONTEXT_MENU_IDS.directory] };
}
