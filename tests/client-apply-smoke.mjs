/**
 * client 装配路径冒烟：在 node 里用桩 ctx 执行打包后的 lib/client.js 工厂，
 * 验证注册面（task 2.3「补 client 注册路径冒烟断言」）：
 *  1. apply 不抛错，三个文档渲染器按顺序注册（markdown / json / model3d）；
 *     files 页型不再接管（只注册 bookmarks），共享菜单贡献 file/directory 两笔
 *     + contextMenu.icon keyed 图标
 *  2. model3d definition 形状正确（extension 优先级、loading:'renderer'、二进制后缀子集、title 函数）
 *  3. 渲染器体与工具栏挂到正确的键控槽（key = 渲染器 id；工具栏只有 model3d）
 *  4. 会话内模型快捷入口（turnTail 模型条 / deliverables.file.actions 动作）的
 *     注册分支：id / order / locale 与组件就位（two-model-preview-in-chat）
 *  5. locale 字典注册 zh/en 且含 mp.* 键；右栏默认宽度预置 300
 *  6. documentPreviews 缺席时静默降级：不注册渲染器与会话内入口，但其它槽位照常注册
 *  7. bundle 注册携带 meta.stylesheets（reader-theme.css / explorer.css 两份构建期样式），
 *     且 bundle factory 内不含样式文本、不再手插 <style>（样式通道交还 Modules/renderer）
 * 运行：node tests/client-apply-smoke.mjs（需先 pnpm build）
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const bundlePath = join(root, "lib", "client.js");

const assert = (cond, message) => {
  if (!cond) throw new Error("FAIL: " + message);
};
const eq = (actual, expected, message) =>
  assert(actual === expected, message + `（actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}）`);

/* ---- 载入 bundle factory（模拟 client-modules 的 __ModuleLoader__） ---- */
const code = readFileSync(bundlePath, "utf8");
let registration = null;
const previousWindow = globalThis.window;
globalThis.window = { __ModuleLoader__: { load: (module) => { registration = module; } } };
try {
  vm.runInThisContext(code, { filename: bundlePath });
} finally {
  if (previousWindow === undefined) delete globalThis.window;
  else globalThis.window = previousWindow;
}
const factory = registration?.factory;
assert(typeof factory === "function", "bundle 注册了 factory");
eq(registration.id, "dsh-v-explorer", "bundle id");
assert(typeof registration.meta === "function", "bundle 注册携带 meta 工厂");
const stylesheets = registration.meta()?.stylesheets ?? {};
eq(Object.keys(stylesheets).sort().join(","), "explorer.css,reader-theme.css", "meta.stylesheets 携带两份样式");
const styleText = (name) => {
  const descriptor = stylesheets[name];
  assert(typeof descriptor?.text === "function", `${name}.text 是函数`);
  const css = descriptor.text({ asset: (reference) => reference });
  assert(typeof css === "string" && css.length > 0, `${name}.text 返回非空样式文本`);
  return css;
};
const readerThemeCss = styleText("reader-theme.css");
const explorerCss = styleText("explorer.css");
assert(readerThemeCss.includes(".dve-rp"), "reader-theme.css 是作用域化 Reader Pro 主题");
assert(explorerCss.includes(".dve-paneBody"), "explorer.css 是页型体样式");
assert(!factory.toString().includes(".dve-paneBody"), "factory 内不含页型体样式文本");
assert(!factory.toString().includes(".dve-rp{"), "factory 内不含 Reader Pro 样式文本");
assert(!factory.toString().includes("document.head"), "factory 不再操作 document.head 手插 <style>");
assert(!code.includes("virtual:dve-reader-css"), "virtual:dve-reader-css 虚拟模块已退役");

/** 最小 react 桩：apply 期不渲染组件，只需要模块可解析。 */
const reactStub = {
  createElement: () => null,
  Fragment: Symbol("Fragment"),
  useState: (value) => [typeof value === "function" ? value() : value, () => {}],
  useEffect: () => {},
  useLayoutEffect: () => {},
  useMemo: (compute) => compute(),
  useCallback: (fn) => fn,
  useRef: (value) => ({ current: value }),
  useSyncExternalStore: () => undefined
};
const jsxStub = { jsx: () => null, jsxs: () => null, Fragment: reactStub.Fragment };
const moduleExports = factory((specifier) => {
  if (specifier === "react") return reactStub;
  if (specifier === "react/jsx-runtime") return jsxStub;
  throw new Error(`unexpected require("${specifier}") in lib/client.js`);
});
assert(typeof moduleExports.apply === "function", "bundle 导出 apply");
for (const service of ["documentPreviews", "slots", "locale", "sidebarRightTabs", "sidebarRight", "remote", "remote:workspaceFiles", "remote:desktopFiles", "contextMenus"]) {
  assert(moduleExports.inject.includes(service), `inject 声明包含 ${service}`);
}
assert(!moduleExports.inject.includes("remote.workspaceFiles"), "inject 不再声明旧点号关联键 remote.workspaceFiles");
for (const service of ["slots", "locale", "sessions", "layout"]) {
  assert(moduleExports.inject.includes(service), `Cordis inject 保留服务键 ${service}`);
}
const rootPkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
eq(rootPkg.engines?.dsh, "^0.4.0-rc.1", "package.json engines.dsh 版本门禁");
const declaredPackages = rootPkg.dsh?.client?.inject ?? [];
for (const pkg of [
  "@deepseek-ai/dsh-api-workspace-files",
  "@deepseek-ai/dsh-api-remotes",
  "@deepseek-ai/dsh-client-ui-context-menu",
  "@deepseek-ai/dsh-client-ui-conversation",
  "@deepseek-ai/dsh-client-ui-sidebar-right",
  "@deepseek-ai/dsh-client-ui-sidebar-documentpreview"
]) {
  assert(declaredPackages.includes(pkg), `dsh.client.inject 含到达声明 ${pkg}`);
}
assert(
  moduleExports.inject.every((entry) => !entry.startsWith("@deepseek-ai/")),
  "Cordis inject 只放服务名（包名到达声明在 package.json.dsh.client.inject）"
);

/* ---- 桩 ctx ---- */
function makeCtx({ withPreviews = true } = {}) {
  const record = {
    definitions: [],
    slotRegistrations: [],
    slotInjects: [],
    dictionaries: new Map(),
    rightbar: null,
    menuContributions: [],
    menuNotifies: [],
    disposers: []
  };
  const ctx = {
    effect(fn) {
      const dispose = fn();
      if (typeof dispose === "function") record.disposers.push(dispose);
      return () => {};
    },
    locale: {
      register(namespace, dictionaries) {
        record.dictionaries.set(namespace, dictionaries);
        return () => {};
      },
      bind() {
        return (key) => key;
      }
    },
    slots: {
      inject(name, inject) {
        record.slotInjects.push(name);
        const dispose = inject();
        if (typeof dispose === "function") record.disposers.push(dispose);
        return () => {};
      },
      register(entry, component) {
        record.slotRegistrations.push({ entry, component });
        return () => {};
      }
    },
    sidebarRightTabs: { register: (definition) => { record.slotRegistrations.push({ entry: { name: "sidebarRightTabs", key: definition.id }, definition }); return () => {}; } },
    sidebarRight: {},
    layout: { panels: { setRightbar: (px) => { record.rightbar = px; } } },
    sessions: {
      list: { getSnapshot: () => ({ byId: { s1: { cwd: "C:/w" } } }) }
    },
    contextMenus: {
      register: (contribution) => {
        record.menuContributions.push(contribution);
        return () => {};
      },
      notify: (text, success) => record.menuNotifies.push({ text, success })
    },
    remote: {
      workspaceFiles: { list: () => [], stat: () => {}, readBytes: () => {}, read: () => {} },
      desktopFiles: {
        canOpen: async () => ({ ok: true, value: true }),
        open: async () => ({ ok: true, value: { opened: true } })
      }
    }
  };
  if (withPreviews) ctx.documentPreviews = { register: (definition) => { record.definitions.push(definition); return () => {}; } };
  return { ctx, record };
}

function run(ctx) {
  const warn = console.warn;
  console.warn = () => {};
  try {
    moduleExports.apply(ctx);
  } finally {
    console.warn = warn;
  }
}

/* ---- 1. 正常装配 ---- */
{
  const { ctx, record } = makeCtx();
  run(ctx);

  eq(record.definitions.map((definition) => definition.id).join(","), "dsh-v-explorer/markdown,dsh-v-explorer/json,dsh-v-explorer/model3d", "三个渲染器按序注册");

  const model = record.definitions.find((definition) => definition.id === "dsh-v-explorer/model3d");
  assert(model !== undefined, "model3d definition 已注册");
  eq(model.loading, "renderer", "model3d loading=renderer");
  eq(model.priority, "extension", "model3d extension 优先");
  eq(model.extensions.join(","), "glb,gltf,obj,stl,ply", "model3d extensions");
  eq(model.binaryExtensions.join(","), "glb,stl,ply", "model3d binaryExtensions");
  assert(model.binaryExtensions.every((extension) => model.extensions.includes(extension)), "二进制后缀是扩展名子集");
  eq(model.title(), "mp.title", "model3d title 为 locale 函数（apply 期不崩溃）");

  const bodies = record.slotRegistrations.filter((registration) => registration.entry.name === "sidebar.right.tab.document");
  eq(bodies.map((registration) => registration.entry.key).join(","), "dsh-v-explorer/markdown,dsh-v-explorer/json,dsh-v-explorer/model3d", "三个渲染器体挂键控文档槽");
  for (const body of bodies) {
    eq(body.entry.locale, "dsh-v-explorer", "渲染器体登记 locale 命名空间");
    assert(typeof body.component === "function", "渲染器体是组件");
  }

  const actions = record.slotRegistrations.filter((registration) => registration.entry.name === "sidebar.right.tab.document.action");
  eq(actions.length, 1, "工具栏槽只登记一次");
  eq(actions[0].entry.key, "dsh-v-explorer/model3d", "工具栏 key = 渲染器 id");
  eq(actions[0].entry.locale, "dsh-v-explorer", "工具栏登记 locale 命名空间");

  /* 会话内模型快捷入口（two-model-preview-in-chat） */
  const tails = record.slotRegistrations.filter((registration) => registration.entry.name === "conversation.chat.turnTail");
  eq(tails.length, 1, "turnTail 模型条登记一次");
  eq(tails[0].entry.id, "dsh-v-explorer-model-preview", "turnTail 条目 id");
  eq(tails[0].entry.order, 10, "turnTail 条目排在官方交付卡片（0）之后");
  eq(tails[0].entry.locale, "dsh-v-explorer", "turnTail 条目登记 locale 命名空间");
  assert(typeof tails[0].component === "function", "turnTail 组件是函数");
  assert(record.slotInjects.includes("conversation.chat.turnTail"), "turnTail 经 inject 声明");

  const fileActions = record.slotRegistrations.filter((registration) => registration.entry.name === "deliverables.file.actions");
  eq(fileActions.length, 1, "交付卡片动作登记一次");
  eq(fileActions[0].entry.id, "dsh-v-explorer-model-preview", "卡片动作条目 id");
  eq(fileActions[0].entry.locale, "dsh-v-explorer", "卡片动作登记 locale 命名空间");
  assert(typeof fileActions[0].component === "function", "卡片动作组件是函数");
  assert(record.slotInjects.includes("deliverables.file.actions"), "卡片动作经 inject 声明");

  eq(record.rightbar, 300, "右栏默认宽度预置 300");

  /* 页型：files 让位官方，只注册 bookmarks */
  const tabDefinitions = record.slotRegistrations.filter((registration) => registration.entry.name === "sidebarRightTabs");
  eq(tabDefinitions.length, 1, "只注册一个右侧栏页型（files 不再接管）");
  eq(tabDefinitions[0].definition.kind, "bookmarks", "唯一注册的页型是 bookmarks");
  const paneBodies = record.slotRegistrations.filter((registration) => registration.entry.name === "sidebar.right.pane.tab");
  eq(paneBodies.map((registration) => registration.entry.key).join(","), "dsh-v-explorer/bookmarks", "pane tab 体只挂 bookmarks");
  const paneTitles = record.slotRegistrations.filter((registration) => registration.entry.name === "sidebar.right.pane.tab.title");
  eq(paneTitles.map((registration) => registration.entry.key).join(","), "dsh-v-explorer/bookmarks", "pane tab title 只挂 bookmarks");

  /* contextMenus：两笔贡献（file / directory），同前缀不同 target，排官方 reference 之前 */
  eq(record.menuContributions.length, 2, "contextMenus 两笔贡献");
  eq(record.menuContributions.map((c) => c.target).join(","), "file,directory", "贡献目标分别为 file / directory");
  eq(record.menuContributions.map((c) => c.id).join(","), "dsh-v-explorer.file,dsh-v-explorer.directory", "贡献 id 稳定");
  for (const contribution of record.menuContributions) {
    eq(contribution.order, 200, "贡献 order 排在官方 reference(300) 之前");
    const observed = contribution.observe({ sessionId: "s1", path: "x" });
    assert(Array.isArray(observed) && observed.length === 1, "observe 返回书签快照数据源");
    assert(typeof observed[0].subscribe === "function" && typeof observed[0].getSnapshot === "function", "observe 数据源是 ObservableSnapshot 形态");
  }
  const fileContribution = record.menuContributions.find((c) => c.target === "file");
  const directoryContribution = record.menuContributions.find((c) => c.target === "directory");
  const idsOf = (actions) => actions.map((action) => action.id).join(",");
  eq(idsOf(await fileContribution.resolve({ sessionId: "s1", path: "pages/index.html" })), "openDir,copyPath,browse,bookmark", "file HTML 动作集（无纯文件插入）");
  eq(idsOf(await fileContribution.resolve({ sessionId: "s1", path: "tools/build.bat" })), "openDir,copyPath,launch,bookmark", "file bat 动作集含启动");
  eq(idsOf(await fileContribution.resolve({ sessionId: "s1", path: "README.md" })), "openDir,copyPath,bookmark", "file 普通动作集");
  eq(idsOf(await fileContribution.resolve({ sessionId: "s1", path: ".env" })), "openDir,copyPath", "file 隐藏段无书签条目");
  eq(idsOf(await directoryContribution.resolve({ sessionId: "s1", path: "src/utils" })), "openDir,copyPath,insertToChat,bookmark", "directory 动作集含插入到会话");
  eq(idsOf(await directoryContribution.resolve({ sessionId: "s1", path: ".dsh-v-explorer" })), "openDir,copyPath,insertToChat", "directory 隐藏段无书签条目");
  assert(
    (await fileContribution.resolve({ sessionId: "s1", path: "a.txt" })).every((action) => typeof action.run === "function" && typeof action.failureLabel === "string"),
    "解析出的动作带 run 与本地化 failureLabel"
  );

  /* contextMenu.icon keyed slot：7 个插件图标 */
  const menuIcons = record.slotRegistrations.filter((registration) => registration.entry.name === "contextMenu.icon");
  eq(menuIcons.length, 7, "注册 7 个 contextMenu.icon keyed 图标");
  assert(menuIcons.every((registration) => registration.entry.key.startsWith("dsh-v-explorer.menu.")), "图标 key 带插件前缀");
  assert(new Set(menuIcons.map((registration) => registration.entry.key)).size === 7, "图标 key 不重复");
  assert(menuIcons.every((registration) => typeof registration.component === "function"), "图标组件均为函数");
  const dictionaries = record.dictionaries.get("dsh-v-explorer");
  assert(dictionaries !== undefined, "locale 字典已注册");
  assert(typeof dictionaries.zh["mp.title"] === "string" && dictionaries.zh["mp.title"] !== "", "zh 含 mp.title");
  assert(typeof dictionaries.en["mp.title"] === "string" && dictionaries.en["mp.title"] !== "", "en 含 mp.title");
  eq(Object.keys(dictionaries.zh).sort().join(","), Object.keys(dictionaries.en).sort().join(","), "zh/en 键集合一致");

  for (const dispose of record.disposers) {
    try {
      dispose();
    } catch {
      /* 桩资源释放失败不影响断言 */
    }
  }
}

/* ---- 2. documentPreviews 缺席：静默降级 ---- */
{
  const { ctx, record } = makeCtx({ withPreviews: false });
  run(ctx);
  eq(record.definitions.length, 0, "无 documentPreviews 时不注册渲染器");
  eq(record.slotRegistrations.filter((registration) => registration.entry.name === "sidebar.right.tab.document").length, 0, "无 documentPreviews 时文档体不注册");
  eq(record.slotRegistrations.filter((registration) => registration.entry.name === "conversation.chat.turnTail").length, 0, "3D 未就位时不注册 turnTail 模型条");
  eq(record.slotRegistrations.filter((registration) => registration.entry.name === "deliverables.file.actions").length, 0, "3D 未就位时不注册交付卡片动作");
  assert(record.slotRegistrations.some((registration) => registration.entry.name === "conversation.input.dock"), "其余槽位照常注册（chip 条）");
  assert(record.slotInjects.includes("shell.overlay"), "其余槽位照常注册（overlay）");
  eq(record.menuContributions.length, 2, "文档渲染器缺席不影响 contextMenus 贡献注册");
}

console.log("\nALL CLIENT-APPLY SMOKE TESTS PASSED");
