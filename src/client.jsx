/**
 * dsh-v-explorer — 客户端源码（由 build.mjs 用 esbuild 打包成
 * factory 形式的 lib/client.js；react/@deepseek-ai/* 全部 external）。
 *
 * 官方侧栏接管形态（change official-sidebar-adoption）：
 *  - 文档渲染器：documentPreviews 注册 Reader Pro markdown（extensions
 *    ["md","markdown"]，extension 带默认胜出官方 markdown）与 JSON 美化
 *    （extensions ["json"]），体挂 sidebar.right.tab.document 座；load-more
 *    由官方宿主托管（scrollportRef），行号导航自消费 navigation.params.line
 *  - 页型：sidebarRightTabs 注册 files（kind "files"，extension 接管官方树，
 *    guide 顺序 10）与 bookmarks（kind "bookmarks"，guide 顺序 20）；体挂
 *    sidebar.right.pane.tab 座。官方树的下拉仍在，可切回
 *  - 变更流：workspaceFiles.changes 的插件聚合订阅（官方 ChangeFeed 私有），
 *    0.3.0-rc.2 起为按目录 watch 三参形态（watchPath = 会话 cwd）。宿主目录
 *    watch 只观察直接子项，hub 以「根流 + 展开目录流」覆盖已展开子目录；所有
 *    流帧经同一 follow(sessionId, handler) 分发，树身/书签共享；可见才订阅、
 *    归零释放全部流
 *  - 自动展开（让位语义，change port-dsh-0-2-1-sidebar-yield）：无记忆会话首次
 *    进入时播种一次——展开右栏 + 落出 files + bookmarks 两页（files 保持前台）；
 *    此后让位官方每会话持久化，手动收起/改布局/刷新还原一律不碰
 *    （specs/sidebar-auto-open；驱动信号 ctx.sidebarRight.mounted）
 *  - 书签 SSE 会话作用域：按屏上会话连接 /events（多标签同步）；读数与订阅均走
 *    ctx.sidebarRight.mounted（0.2.1 起 sessions.list.current 已删除，list 提交
 *    不再代表切换）
 *  - 默认宽度：装配时把右栏保存偏好预置为契约最小 300px（layout panels 绑定
 *    动作，官方同路写入），首开 45% 播种不再生效；会话内拖拽宽度由官方承接
 *  - 引用体系（保留项）：composer chip 条（conversation.input.dock）点击改走
 *    官方 openResource（降级复制）；会话窗口框选→引用；宿主 /snapshot 快照
 *    与 pre-step 摘录不变
 *  - 会话内模型快捷入口（two-model-preview-in-chat）：conversation.chat.turnTail
 *    注入本轮模型条、deliverables.file.actions 注入交付卡片「3D 预览」；点击统一
 *    走 fileAddressFor + sidebarRight.openResource，face 缺失回退复制路径
 *  - 跨窗口 UI（toast/框选菜单）挂 shell.overlay 的零尺寸条目——旧 dock 与
 *    预览浮窗整体退役（specs/composer-integration 与 6.x 退役任务）
 *
 * 样式：Reader Pro 主题与页型体 CSS 由 build.mjs 生成到 bundle `meta.stylesheets`
 * （reader-theme.css / explorer.css），经 Modules/renderer 通道安装与清理；factory 内
 * 不内嵌样式文本，运行时也不操作 document.head。
 *
 * 降级（design D9）：sidebarRightTabs / documentPreviews / remote.workspaceFiles
 * 任一缺席时跳过对应注册面（console.warn 一次），chips/框选照常；
 * `ctx.sidebarRight.mounted` 观察口缺席时，自动展开与书签 SSE 各自警告一次并
 * 跳过（chip 条级降级）——与 0.1.2 的「响亮失败」不同，这是对未知新版的静默降级。
 */
import { services, provideServices } from "./services.mjs";
import { ctxRef } from "./input-facade.mjs";
import { sessionCwdOf } from "./session-cwd.mjs";
import { dictionaries } from "./dictionaries.mjs";
import { createChangesHub } from "./changes-hub.mjs";
import { installBookmarksEvents } from "./bookmarks-events.mjs";
import { installConversationSelection, OverlayUi } from "./ui-bus.jsx";
import { createRowActions } from "./row-menu.jsx";
import { installAutoOpen } from "./auto-open.mjs";
import { installRightbarDefaultWidth } from "./rightbar-width.mjs";
import { RefChipBar } from "./chips.jsx";
import { filesTabDefinition, FilesTabBody, FILES_TAB_ID, GuideFolderGlyph, hookBookmarkVersion } from "./files-tab.jsx";
import { bookmarksTabDefinition, BookmarksTabBody, BOOKMARKS_TAB_ID, GuideBookmarkGlyph } from "./bookmarks-tab.jsx";
import { readerMarkdownDefinition, ReaderMarkdownBody, READER_MARKDOWN_ID } from "./reader-markdown.jsx";
import { readerJsonDefinition, ReaderJsonBody, READER_JSON_ID } from "./reader-json.jsx";
import { ModelPreviewBody, ModelPreviewAction } from "./model-preview.jsx";
import { MODEL_PREVIEW_ID, modelPreviewDefinition } from "./model-preview-shared.mjs";
import { ModelPreviewFileAction, ModelPreviewTurnTail } from "./model-preview-chat.jsx";
import { inChatModelEntriesDecision } from "./model-preview-chat.mjs";

const NS = "dsh-v-explorer";

/** Cordis 服务依赖（loader 等这些服务就绪后才 apply；服务键由 Cordis 注入）。
 *  模块到达保证另由 package.json 的 `dsh.client.inject`（裸包名）声明——0.3.0-rc.2
 *  的 client-modules 用清单里的包名边排序/预取工厂，Cordis inject 仍是服务名；
 *  官方 client 包同样同时声明 `remote` / `remote.workspaceFiles` 服务键，故保留。
 *  `sessions` 只读 `list.byId`（cwd 等会话摘要），屏上会话一律走
 *  `sidebarRight.mounted`（0.2.1 起 list 快照无 current）。 */
export const inject = [
  "slots",
  "locale",
  "sessions",
  "layout",
  "sidebarRightTabs",
  "sidebarRight",
  "documentPreviews",
  "remote",
  "remote.workspaceFiles"
];

/* 样式：Reader Pro 主题与页型体 CSS 由 build.mjs 生成到 bundle meta.stylesheets
 * （reader-theme.css / explorer.css），由 Modules/renderer 负责安装与清理；本 factory
 * 内不内嵌 CSS 文本，也不在运行时操作 document.head。 */

/* ── 页型 title 座（chip 徽标用；icon 由 guide 定义提供） ── */

function FilesTabTitle({ t }) {
  return <span className="dve-tabTitle">{t("files.typeLabel")}</span>;
}

function BookmarksTabTitle({ t }) {
  return <span className="dve-tabTitle">{t("bm.typeLabel")}</span>;
}

/* ------------------------------------------------------------------ *
 * 插件主体
 * ------------------------------------------------------------------ */

export function apply(ctx) {
  ctxRef.current = ctx;
  ctx.locale.register(NS, dictionaries);
  const t = ctx.locale.bind(NS);
  provideServices({ t, actions: createRowActions(t), ctxRef });

  /* 右栏默认宽度落定契约最小值（独立于页型接管面——降级形态同样生效；
   * 形状探测缺席即 warn 跳过，见 src/rightbar-width.mjs）。 */
  installRightbarDefaultWidth(ctx);

  /* 注册面探测（design D9：缺席即静默跳过对应面，一次 warn）。 */
  const previews = ctx.documentPreviews;
  const tabs = ctx.sidebarRightTabs;
  const sidebar = ctx.sidebarRight;
  const remoteOk = typeof ctx.remote?.workspaceFiles?.list === "function";
  const missing = [];
  if (!previews) missing.push("documentPreviews");
  if (!tabs || !sidebar) missing.push("sidebarRightTabs/sidebarRight");
  if (!remoteOk) missing.push("remote.workspaceFiles");
  if (missing.length > 0) {
    console.warn("[dsh-v-explorer] official sidebar faces unavailable, skipping:", missing.join(", "));
  }

  /* 文档渲染器：Reader Pro markdown + JSON 美化 + 3D 模型（extension 胜默认）。
     官方契约（DocumentPreviewDefinition）：title 是 () => string 的 locale
     函数——工具栏渲染时才求值；传字符串会在 selected.title() 处崩溃。
     `model3dReady` 记录 3D 定义与体/工具栏是否全部挂上：会话内快捷入口只在
     3D 真正可用时注册（前置未就位 → 整体不注册，杜绝半失效入口）。 */
  let model3dReady = false;
  if (previews) {
    try {
      previews.register(readerMarkdownDefinition(() => t("rd.markdown")));
      previews.register(readerJsonDefinition(() => t("rd.json")));
      /* 3D：loading:'renderer' 自管加载；二进制后缀（glb/stl/ply）声明后无纯文本
         回退，gltf/obj 保留官方文本渲染器作为下拉备选（spec model-preview-renderer）。 */
      previews.register(modelPreviewDefinition(() => t("mp.title")));
      ctx.slots.inject("sidebar.right.tab.document", () =>
        ctx.slots.register({ name: "sidebar.right.tab.document", key: READER_MARKDOWN_ID, locale: NS }, ReaderMarkdownBody)
      );
      ctx.slots.inject("sidebar.right.tab.document", () =>
        ctx.slots.register({ name: "sidebar.right.tab.document", key: READER_JSON_ID, locale: NS }, ReaderJsonBody)
      );
      ctx.slots.inject("sidebar.right.tab.document", () =>
        ctx.slots.register({ name: "sidebar.right.tab.document", key: MODEL_PREVIEW_ID, locale: NS }, ModelPreviewBody)
      );
      /* 渲染器专属工具栏控件（重置视角 / 线框 / 网格地面），与体共享 tab 级视图态。 */
      ctx.slots.inject("sidebar.right.tab.document.action", () =>
        ctx.slots.register({ name: "sidebar.right.tab.document.action", key: MODEL_PREVIEW_ID, locale: NS }, ModelPreviewAction)
      );
      model3dReady = true;
    } catch (error) {
      console.warn("[dsh-v-explorer] document renderer registration skipped:", error);
    }
  }

  /* 会话内模型快捷入口（two-model-preview-in-chat）：Turn 尾部模型条 + 交付卡片
     「3D 预览」动作。两处都只消费既有 surface（list 槽 + openResource）；
     注册决策 = 3D 渲染器就位 + 共享扩展名常量可用（model-preview-chat.mjs，node 可测）。 */
  const inChatEntries = inChatModelEntriesDecision({ rendererReady: model3dReady });
  if (!inChatEntries.enabled) {
    console.warn(
      "[dsh-v-explorer] in-chat model entries skipped:",
      inChatEntries.reason === "renderer" ? "3D document renderer unavailable" : "model extension constants unavailable"
    );
  } else {
    try {
      ctx.slots.inject("conversation.chat.turnTail", () =>
        ctx.slots.register(
          {
            name: "conversation.chat.turnTail",
            id: "dsh-v-explorer-model-preview",
            order: 10,
            locale: NS
          },
          ModelPreviewTurnTail
        )
      );
      ctx.slots.inject("deliverables.file.actions", () =>
        ctx.slots.register(
          { name: "deliverables.file.actions", id: "dsh-v-explorer-model-preview", locale: NS },
          ModelPreviewFileAction
        )
      );
    } catch (error) {
      console.warn("[dsh-v-explorer] in-chat model entries registration skipped:", error);
    }
  }

  /* 页型接管：files（extension 胜官方内置）+ bookmarks；变更流与自动展开只在
     侧栏面完整时装配。 */
  if (tabs && sidebar && remoteOk) {
    try {
      tabs.register(filesTabDefinition(t, { folder: GuideFolderGlyph }));
      tabs.register(bookmarksTabDefinition(t, { bookmark: GuideBookmarkGlyph }));
      ctx.slots.inject("sidebar.right.pane.tab", () =>
        ctx.slots.register({ name: "sidebar.right.pane.tab", key: FILES_TAB_ID, locale: NS }, FilesTabBody)
      );
      ctx.slots.inject("sidebar.right.pane.tab", () =>
        ctx.slots.register({ name: "sidebar.right.pane.tab", key: BOOKMARKS_TAB_ID, locale: NS }, BookmarksTabBody)
      );
      ctx.slots.inject("sidebar.right.pane.tab.title", () =>
        ctx.slots.register({ name: "sidebar.right.pane.tab.title", key: FILES_TAB_ID, locale: NS }, FilesTabTitle)
      );
      ctx.slots.inject("sidebar.right.pane.tab.title", () =>
        ctx.slots.register({ name: "sidebar.right.pane.tab.title", key: BOOKMARKS_TAB_ID, locale: NS }, BookmarksTabTitle)
      );
      provideServices({
        hub: createChangesHub(
          () => ctxRef.current?.remote,
          (sessionId) => sessionCwdOf(ctxRef.current, sessionId)
        )
      });
      /* ★ 角标随书签仓库变化实时刷新（files-tab 的 repo→版本号桥，装一次）。 */
      hookBookmarkVersion();
      installAutoOpen(ctx);
    } catch (error) {
      console.warn("[dsh-v-explorer] sidebar page registration skipped:", error);
    }
  }

  /* 引用 chip 条：session 作用域 slot，无 store（数据走模块级仓库/facade）。 */
  ctx.slots.inject("conversation.input.dock", () =>
    ctx.slots.register({ name: "conversation.input.dock", id: "dsh-v-explorer-ref-chips", order: 10, locale: NS }, RefChipBar)
  );

  /* 跨窗口 UI（toast 栈 / 会话框选菜单）：root 作用域零尺寸条目。 */
  ctx.slots.inject("shell.overlay", () =>
    ctx.slots.register({ name: "shell.overlay", id: "dsh-v-explorer-ui", order: 60 }, OverlayUi)
  );

  /* 会话窗口框选 → 引用（保留项；预览框选入口已随浮窗退役）。 */
  installConversationSelection(ctx, ctxRef, t);

  /* 书签多标签页同步（/events 上的 bookmarks-changed）。 */
  installBookmarksEvents(ctx);
}
