/**
 * context-menu-actions 冒烟测试（specs/files-explorer / composer-integration）：
 *  1. 目标解析：相对路径保留、绝对路径按 cwd 剥 rel、根 cwd → 空 rel、hostId 透传、
 *     文件/目录目标生成 Host 绝对路径
 *  2. 条目过滤：文件/目录动作集、html/bat 扩展名门控、隐藏段无书签、根/工作区外
 *     绝对路径无书签、file 无「插入到会话」、目录有「插入到会话」、desktopAvailable
 *     为 false 或路径不可绝对化时打开类条目隐藏且其余动作保留
 *  3. 动作层：desktopFiles reveal/关联打开（绝对路径）、非 ok/carrier 抛错都 reject 走
 *     failureLabel、/launch 宿主路由、文件夹 mention 追加草稿/含空格引号/降级复制、
 *     其余失败提示不抛未捕获异常、toggle 幂等参数
 *  4. observe 翻转：书签仓库增删触发订阅，同目标重解析在「加入 ↔ 移除」间翻转
 *  5. 注册：两笔贡献（file/directory）+ contextMenu.icon keyed slot；resolve 现查
 *     canOpen（false/抛错隐藏两条动作）；无 contextMenus 服务时降级 registered:false
 * 运行：node tests/context-menu-actions-smoke.mjs
 */
import {
  CONTEXT_MENU_IDS,
  CONTEXT_MENU_ORDER,
  MENU_ICON_KEYS,
  bookmarkObservable,
  buildMenuActions,
  createMenuActions,
  installContextMenuActions,
  resolveMenuTarget
} from "../src/context-menu-actions.mjs";
import { bookmarkRepo } from "../src/bookmark-repo.mjs";

const assert = (cond, message) => {
  if (!cond) throw new Error("FAIL: " + message);
};
const eq = (actual, expected, message) =>
  assert(actual === expected, `${message}（actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}）`);
const t = (key) => key;
const idsOf = (actions) => actions.map((action) => action.id).join(",");
const noopActions = {
  openDir() {}, copyPath() {}, insertFolderRef() {}, browseHtml() {}, launch() {}, toggleBookmark() {}
};

/* ── 1. 目标解析 ── */
{
  const relativeDir = resolveMenuTarget("directory", { sessionId: "s1", path: "src/utils", hostId: "h1" }, "C:/w");
  eq(relativeDir.path, "src/utils", "相对目录路径保留");
  eq(relativeDir.isDir, true, "directory kind → isDir");
  eq(relativeDir.relative, true, "相对路径标记");
  eq(relativeDir.hostId, "h1", "hostId 透传");
  eq(relativeDir.hidden, false, "普通路径非隐藏");
  eq(relativeDir.absolutePath, "C:/w/src/utils", "相对目录目标生成 Host 绝对路径");

  const absoluteFile = resolveMenuTarget("file", { sessionId: "s1", path: "C:\\w\\src\\a.ts" }, "C:/w");
  eq(absoluteFile.path, "src/a.ts", "绝对路径按 cwd 剥成 rel");
  eq(absoluteFile.absolutePath, "C:/w/src/a.ts", "绝对文件目标保留 Host 绝对路径");
  eq(absoluteFile.kinds.html, false, "绝对路径同样计算扩展名门控");
  eq(absoluteFile.relative, true, "cwd 内绝对路径归一后视为工作区相对");

  const root = resolveMenuTarget("directory", { sessionId: "s1", path: "C:/w" }, "C:/w");
  eq(root.path, "", "根 cwd → 空 rel");
  eq(root.relative, false, "根不是可书签/可引用的相对路径");
  assert(root.cwd === "C:/w", "cwd 保留");
  eq(root.absolutePath, "C:/w", "根目录目标绝对路径为 cwd");

  const outside = resolveMenuTarget("file", { sessionId: "s1", path: "D:/other/a.txt" }, "C:/w");
  eq(outside.path, "D:/other/a.txt", "工作区外绝对路径不伪造 rel");
  eq(outside.relative, false, "工作区外绝对路径标记 relative=false");
  eq(outside.absolutePath, "D:/other/a.txt", "工作区外绝对路径仍原样作为 Host 路径");

  const hidden = resolveMenuTarget("file", { sessionId: "s1", path: ".dsh-v-explorer/bookmarks.json" }, "C:/w");
  eq(hidden.hidden, true, "深层隐藏段命中");
  eq(resolveMenuTarget("directory", { sessionId: "s1", path: "./my dir" }, "C:/w").path, "my dir", "去前导 ./、保留空格");
}

/* ── 2. 条目过滤与 toggle 文案 ── */
{
  const actionsOf = (kind, path, { cwd = "C:/w", bookmarked = false } = {}) =>
    buildMenuActions(kind, resolveMenuTarget(kind, { sessionId: "s1", path }, cwd), {
      t,
      bookmarked,
      actions: noopActions,
      desktopAvailable: true
    });
  const actionsWithoutDesktop = (kind, path) =>
    buildMenuActions(kind, resolveMenuTarget(kind, { sessionId: "s1", path }, "C:/w"), {
      t,
      bookmarked: false,
      actions: noopActions,
      desktopAvailable: false
    });

  const html = actionsOf("file", "pages/index.html");
  eq(idsOf(html), "openDir,copyPath,browse,bookmark", "HTML 文件动作集");
  eq(html.find((a) => a.id === "bookmark").label, "menu.addBookmark", "未收藏显示加入书签");
  eq(html.find((a) => a.id === "browse").icon.key, MENU_ICON_KEYS.browse, "浏览动作带图标 key");
  assert(html.every((a) => a.failureLabel === "ex.toastFail"), "动作带本地化 failureLabel");
  assert(!html.some((a) => a.id === "insertToChat"), "file 不提供插入到会话");

  const htm = actionsOf("file", "page.HTM");
  assert(htm.some((a) => a.id === "browse"), ".htm 大写扩展名命中");
  const xhtml = actionsOf("file", "page.xhtml");
  assert(xhtml.some((a) => a.id === "browse"), ".xhtml 命中");

  const bat = actionsOf("file", "tools/BUILD.BAT");
  eq(idsOf(bat), "openDir,copyPath,launch,bookmark", "bat 大写扩展名命中启动");
  const cmd = actionsOf("file", "tools/build.cmd");
  assert(cmd.some((a) => a.id === "launch"), ".cmd 命中启动");

  const plain = actionsOf("file", "README.md");
  eq(idsOf(plain), "openDir,copyPath,bookmark", "普通文件动作集");
  const plainEnv = actionsOf("file", ".env");
  eq(idsOf(plainEnv), "openDir,copyPath", "隐藏文件不提供书签条目");

  const dir = actionsOf("directory", "src/utils");
  eq(idsOf(dir), "openDir,copyPath,insertToChat,bookmark", "目录动作集");
  const dirBookmarked = actionsOf("directory", "src/utils", { bookmarked: true });
  eq(dirBookmarked.find((a) => a.id === "bookmark").label, "menu.removeBookmark", "已收藏显示移除书签");
  eq(dirBookmarked.find((a) => a.id === "bookmark").icon.key, MENU_ICON_KEYS.removeBookmark, "移除书签图标 key");
  const hiddenDir = actionsOf("directory", ".dsh-v-explorer");
  eq(idsOf(hiddenDir), "openDir,copyPath,insertToChat", "隐藏目录不提供书签但保留插入");
  const root = actionsOf("directory", "C:/w");
  eq(idsOf(root), "openDir,copyPath", "根目录不提供插入与书签");
  const outside = actionsOf("file", "D:/other/a.txt");
  eq(idsOf(outside), "openDir,copyPath", "工作区外绝对路径不提供书签");

  eq(idsOf(actionsWithoutDesktop("file", "pages/index.html")), "copyPath,bookmark", "无原生适配器：HTML 隐藏 openDir/browse");
  eq(idsOf(actionsWithoutDesktop("directory", "src/utils")), "copyPath,insertToChat,bookmark", "无原生适配器：目录其余动作保留");
  eq(idsOf(actionsWithoutDesktop("file", "tools/build.bat")), "copyPath,launch,bookmark", "无原生适配器：launch 仍保留");
  const noCwd = buildMenuActions("file", resolveMenuTarget("file", { sessionId: "s1", path: "pages/index.html" }), {
    t,
    bookmarked: false,
    actions: noopActions,
    desktopAvailable: true
  });
  eq(idsOf(noCwd), "copyPath,bookmark", "相对目标无 cwd 无法绝对化时隐藏打开类动作");
}

/* ── 3. 动作层：desktopFiles / 复制 / 文件夹 mention / 降级 / 失败提示 ── */
(async () => {
  const notes = [];
  const posts = [];
  const copies = [];
  const appends = [];
  const bookmarkCalls = [];
  const openCalls = [];
  let appendOk = true;
  let copyOk = true;
  const desktopFiles = {
    async canOpen() {
      return { ok: true, value: true };
    },
    async open(request) {
      openCalls.push(request);
      if (request.path.endsWith("/boom")) {
        return { ok: false, error: { code: "gateway/bad-request", message: "Path has no verified Host path" } };
      }
      if (request.path.endsWith("/drop.html")) throw new Error("carrier down");
      return { ok: true, value: { opened: true } };
    }
  };
  const assertRejects = async (promise, needle, message) => {
    let caught;
    try {
      await promise;
    } catch (error) {
      caught = error;
    }
    assert(caught instanceof Error, message + "（应 reject）");
    assert(String(caught.message).includes(needle), message + `（原因应含 ${needle}，实际 ${caught.message}）`);
  };
  const actions = createMenuActions(
    t,
    (text, success) => notes.push({ text, success }),
    {
      apiPost: async (route, body) => {
        posts.push({ route, body });
        if (route === "/launch" && body.path === "bad.bat") throw new Error("launch denied");
        return {};
      },
      copyText: async (text) => {
        copies.push(text);
        return copyOk;
      },
      getCtx: () => ({ fake: true, remote: { desktopFiles } }),
      appendToDraft: (ctx, sessionId, token) => {
        appends.push({ ctx, sessionId, token });
        return appendOk;
      },
      bookmarkRepo: {
        add: async (...args) => bookmarkCalls.push({ op: "add", args }),
        remove: async (...args) => {
          bookmarkCalls.push({ op: "remove", args });
          if (args[2] === "fail-bookmark") throw new Error("bookmark denied");
        }
      }
    }
  );

  assert(await actions.openDir("C:/w/src/utils") === true, "openDir 成功");
  eq(JSON.stringify(openCalls.at(-1)), JSON.stringify({ path: "C:/w/src/utils", action: "reveal" }), "openDir 调 desktopFiles.open reveal 绝对路径");
  await assertRejects(actions.openDir("C:/w/boom"), "Path has no verified Host path", "openDir 非 ok 时 reject");
  await assertRejects(actions.openDir(""), "absolute Host path", "空路径 reject");

  assert(await actions.browseHtml("C:/w/pages/index.html") === true, "browseHtml 成功");
  eq(JSON.stringify(openCalls.at(-1)), JSON.stringify({ path: "C:/w/pages/index.html" }), "browseHtml 调 desktopFiles.open 省略 action");
  assert(!("action" in openCalls.at(-1)), "关联打开请求不带 action");
  await assertRejects(actions.browseHtml("C:/w/drop.html"), "carrier down", "browseHtml carrier 抛错时 reject");
  eq(notes.length, 0, "desktopFiles 失败不自造 toast（由官方菜单 failureLabel 通道提示）");

  /* 菜单条目把绝对路径传进动作层，失败通过 run 的 reject 交给官方失败通道。 */
  const menuOpenCalls = [];
  const spyActions = {
    ...noopActions,
    openDir: (abs) => menuOpenCalls.push({ kind: "openDir", abs }),
    browseHtml: (abs) => menuOpenCalls.push({ kind: "browse", abs })
  };
  const fileMenu = buildMenuActions("file", resolveMenuTarget("file", { sessionId: "s1", path: "docs/report.md" }, "C:/w"), {
    t,
    bookmarked: false,
    actions: spyActions,
    desktopAvailable: true
  });
  await fileMenu.find((a) => a.id === "openDir").run();
  eq(menuOpenCalls.at(-1).abs, "C:/w/docs/report.md", "文件目标 reveal 传文件绝对路径");

  const dirMenu = buildMenuActions("directory", resolveMenuTarget("directory", { sessionId: "s1", path: "src/utils" }, "C:/w"), {
    t,
    bookmarked: false,
    actions: spyActions,
    desktopAvailable: true
  });
  await dirMenu.find((a) => a.id === "openDir").run();
  eq(menuOpenCalls.at(-1).abs, "C:/w/src/utils", "目录目标 reveal 传目录绝对路径");

  const htmlMenu = buildMenuActions("file", resolveMenuTarget("file", { sessionId: "s1", path: "pages/index.html" }, "C:/w"), {
    t,
    bookmarked: false,
    actions: spyActions,
    desktopAvailable: true
  });
  const browseItem = htmlMenu.find((a) => a.id === "browse");
  assert(browseItem.failureLabel === "ex.toastFail", "打开动作带本地化 failureLabel");
  await browseItem.run();
  eq(menuOpenCalls.at(-1).abs, "C:/w/pages/index.html", "HTML 关联打开传绝对路径");

  const failingMenu = buildMenuActions("file", resolveMenuTarget("file", { sessionId: "s1", path: "drop.html" }, "C:/w"), {
    t,
    bookmarked: false,
    actions,
    desktopAvailable: true
  });
  await assertRejects(failingMenu.find((a) => a.id === "browse").run(), "carrier down", "菜单 run reject 交给 failureLabel");

  assert(await actions.copyPath("src/utils") === true, "copyPath 成功");
  eq(copies.at(-1), "src/utils", "copyPath 复制 rel 路径");
  eq(notes.at(-1).text, "ex.toastCopied", "copyPath 成功提示");
  eq(notes.at(-1).success, true, "成功提示 success=true");
  copyOk = false;
  assert(await actions.copyPath("x") === false, "copyPath 失败返回 false");
  eq(notes.at(-1).text, "ex.toastFail", "copyPath 失败提示");

  assert(await actions.launch("s1", "tools/build.bat") === true, "launch 成功");
  eq(posts.at(-1).route, "/launch", "launch 调用 /launch");
  eq(notes.at(-1).text, "ex.toastLaunched", "launch 成功用「已启动」文案");
  assert(await actions.launch("s1", "bad.bat") === false, "launch 失败返回 false");
  assert(notes.at(-1).text.includes("launch denied"), "launch 失败原因透传");

  /* 文件夹 mention：facade 可达 → 写草稿 */
  assert(await actions.insertFolderRef("s1", "src/utils") === true, "文件夹插入成功");
  eq(appends.at(-1).token, "@src/utils/", "普通目录 mention 形态");
  eq(appends.at(-1).sessionId, "s1", "写会话草稿");
  eq(notes.at(-1).text, "ex.toastRefInserted", "插入成功提示");
  assert(await actions.insertFolderRef("s1", "my dir") === true, "含空格文件夹插入成功");
  eq(appends.at(-1).token, '@"my dir/"', "含空格目录 mention 为闭合引号形态");

  /* facade 不可达 → 降级复制 mention 文本 */
  appendOk = false;
  copyOk = true;
  assert(await actions.insertFolderRef("s1", "my dir") === true, "facade 不可达降级复制成功");
  eq(copies.at(-1), '@"my dir/"', "降级复制 mention 文本");
  eq(notes.at(-1).text, "ex.toastRefCopied", "降级复制提示");
  copyOk = false;
  assert(await actions.insertFolderRef("s1", "my dir") === false, "降级复制失败返回 false");
  eq(notes.at(-1).text, "ex.toastFail", "降级复制失败提示");
  const beforeInvalid = notes.length;
  assert(await actions.insertFolderRef("s1", "..") === false, "非法相对路径不写入");
  eq(notes.length, beforeInvalid + 1, "非法路径给出提示但不抛错");
  assert(await actions.insertFolderRef("s1", "") === false, "根目录 mention 不可写");
  assert(await actions.insertFolderRef("s1", 'a"b') === false, "内嵌引号不可表示");

  /* toggle：按当前收藏态调用 add / remove；失败提示不抛错 */
  assert(await actions.toggleBookmark("s1", "src/utils", false) === true, "未收藏 → add");
  eq(bookmarkCalls.at(-1).op, "add", "调用 repo.add");
  eq(JSON.stringify(bookmarkCalls.at(-1).args.slice(1)), JSON.stringify(["s1", "src/utils"]), "add 参数为 sessionId/rel");
  assert(await actions.toggleBookmark("s1", "src/utils", true) === true, "已收藏 → remove");
  eq(bookmarkCalls.at(-1).op, "remove", "调用 repo.remove");
  assert(await actions.toggleBookmark("s1", "fail-bookmark", true) === false, "书签失败返回 false");
  assert(notes.at(-1).text.includes("bookmark denied"), "书签失败原因走提示通道");

  /* ── 4. observe 翻转：真实 bookmarkRepo + stub fetch ── */
  {
    const originalFetch = globalThis.fetch;
    let list = [];
    globalThis.fetch = async (url, init) => {
      const body = JSON.parse(init?.body ?? "{}");
      const href = String(url);
      if (href.endsWith("/bookmark-add")) {
        list = [...list, { path: body.path, addedAt: "2026-01-01T00:00:00.000Z", exists: true, isDir: body.path === "src/utils" }];
      } else if (href.endsWith("/bookmark-remove")) {
        list = list.filter((entry) => entry.path !== body.path);
      }
      return { ok: true, status: 200, statusText: "OK", json: async () => ({ bookmarks: list }) };
    };
    try {
      const realNotify = [];
      const realActions = createMenuActions(t, (text, success) => realNotify.push({ text, success }));
      const observable = bookmarkObservable("sToggle");
      let changes = 0;
      const off = observable.subscribe(() => { changes += 1; });
      const resolveActions = () =>
        buildMenuActions("directory", resolveMenuTarget("directory", { sessionId: "sToggle", path: "src/utils" }, "C:/w"), {
          t,
          bookmarked: bookmarkRepo.has("sToggle", "src/utils"),
          actions: realActions,
          desktopAvailable: true
        });
      eq(resolveActions().find((a) => a.id === "bookmark").label, "menu.addBookmark", "初始未收藏");
      assert(await realActions.toggleBookmark("sToggle", "src/utils", false) === true, "真实 repo add 成功");
      assert(changes >= 1, "书签增删触发 observe 数据源订阅");
      eq(resolveActions().find((a) => a.id === "bookmark").label, "menu.removeBookmark", "add 后同目标重解析翻转为移除");
      assert(bookmarkRepo.has("sToggle", "src/utils") === true, "repo 快照含新书签");
      assert(await realActions.toggleBookmark("sToggle", "src/utils", true) === true, "真实 repo remove 成功");
      eq(resolveActions().find((a) => a.id === "bookmark").label, "menu.addBookmark", "remove 后翻转回加入");
      off();
    } finally {
      globalThis.fetch = originalFetch;
    }
  }

  /* ── 5. 注册：两笔贡献 + 图标 + canOpen 降级；无服务时降级 ── */
  {
    const registered = [];
    const iconEntries = [];
    const effectLabels = [];
    let desktopOpenAvailable = true;
    let canOpenCalls = 0;
    const ctx = {
      effect(fn, label) {
        effectLabels.push(label);
        const dispose = fn();
        return typeof dispose === "function" ? dispose : () => {};
      },
      contextMenus: {
        register(contribution) {
          registered.push(contribution);
          return () => {};
        },
        notify() {}
      },
      sessions: {
        list: { getSnapshot: () => ({ byId: { s1: { cwd: "C:/w" } } }) }
      },
      remote: {
        desktopFiles: {
          async canOpen() {
            canOpenCalls += 1;
            return { ok: true, value: desktopOpenAvailable };
          },
          async open() {
            return { ok: true, value: { opened: true } };
          }
        }
      },
      slots: {
        inject(name, inject) { return inject(); },
        register(entry, component) {
          iconEntries.push({ entry, component });
          return () => {};
        }
      }
    };
    const icons = Object.fromEntries(Object.keys(MENU_ICON_KEYS).map((name) => [MENU_ICON_KEYS[name], () => null]));
    const result = installContextMenuActions(ctx, { t, actions: noopActions, icons });
    assert(result.registered === true, "安装返回 registered");
    eq(registered.length, 2, "注册两笔贡献");
    eq(registered.map((c) => c.id).join(","), `${CONTEXT_MENU_IDS.file},${CONTEXT_MENU_IDS.directory}`, "贡献 id");
    eq(registered.map((c) => c.target).join(","), "file,directory", "贡献 target");
    assert(registered.every((c) => c.order === CONTEXT_MENU_ORDER), "贡献 order 一致");
    eq(effectLabels.length, 2, "贡献挂 effect 生命周期");
    for (const contribution of registered) {
      const observed = contribution.observe({ sessionId: "sObserve", path: "a" });
      assert(Array.isArray(observed) && observed.length === 1, "observe 返回一个书签数据源");
      assert(typeof observed[0].getSnapshot === "function", "数据源可读快照");
      const resolved = await contribution.resolve({ sessionId: "s1", path: contribution.target === "file" ? "a.html" : "src/utils" });
      assert(Array.isArray(resolved) && resolved.length === 4, "resolve 返回条目数组");
      assert(resolved.every((action) => typeof action.run === "function"), "条目带可执行 run");
    }
    eq(iconEntries.length, 7, "注册 7 个 contextMenu.icon 图标");
    assert(iconEntries.every(({ entry }) => entry.name === "contextMenu.icon"), "图标挂 contextMenu.icon slot");
    assert(new Set(iconEntries.map(({ entry }) => entry.key)).size === 7, "图标 key 唯一");

    desktopOpenAvailable = false;
    const callsBeforeHidden = canOpenCalls;
    const hiddenFile = registered.find((c) => c.target === "file");
    const hiddenDir = registered.find((c) => c.target === "directory");
    const hiddenFileActions = await hiddenFile.resolve({ sessionId: "s1", path: "pages/index.html" });
    eq(idsOf(hiddenFileActions), "copyPath,bookmark", "canOpen false：HTML 隐藏 openDir/browse，其余动作保留");
    const hiddenDirActions = await hiddenDir.resolve({ sessionId: "s1", path: "src/utils" });
    eq(idsOf(hiddenDirActions), "copyPath,insertToChat,bookmark", "canOpen false：目录隐藏 openDir，其余动作保留");
    eq(canOpenCalls, callsBeforeHidden + 2, "每次 resolve 现查 canOpen（不做长缓存）");

    desktopOpenAvailable = true;
    const restoredFile = await hiddenFile.resolve({ sessionId: "s1", path: "pages/index.html" });
    eq(idsOf(restoredFile), "openDir,copyPath,browse,bookmark", "canOpen 恢复后打开类动作重新出现");

    ctx.remote.desktopFiles.canOpen = async () => {
      throw new Error("carrier down");
    };
    const failedCanOpen = await hiddenFile.resolve({ sessionId: "s1", path: "pages/index.html" });
    eq(idsOf(failedCanOpen), "copyPath,bookmark", "canOpen 查询抛错时静默隐藏打开类动作");
    assert(Array.isArray(await registered[0].resolve({})), "畸形 target 不抛错");

    const missing = installContextMenuActions({ effect() {}, slots: { inject() {}, register() {} } }, { t, actions: noopActions, icons });
    eq(missing.registered, false, "contextMenus 缺席时降级 registered:false");
  }

  console.log("\nALL CONTEXT-MENU-ACTIONS SMOKE TESTS PASSED");
  process.exit(0);
})().catch((error) => {
  console.error("SMOKE FAILED:", error.message);
  process.exit(1);
});
