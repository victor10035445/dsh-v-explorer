/**
 * changes-hub 冒烟测试（0.4.0-rc.1 WorkspaceLocation changes 迁移 + 多目录聚合）：
 *  1. WorkspaceLocation 形态 changes(sessionId, { path: watchPath }, signal)，watchPath = 会话 cwd；
 *     根流每会话一条、两个 follower 共享；归零 dispose
 *  2. cwd 未就绪时不建流；后续 follow 重读快照，就绪即补建
 *  3. 流结束且仍有 follower → 2s 后重建流（重启计时），location.path 仍取 cwd
 *  4. remote 缺席时 follow 仍可登记（降级不抛错）；disposeAll 全部释放
 *  5. 多目录聚合：根流 + 展开目录流；根/等价路径去重；帧分发；收起即释放该目录流
 *  6. owner 共享：两个书签 tab owner 发布同一目录只留一条流；撤销一个 owner 不
 *     影响另一个；最后一个持有者撤销才释放；根流保留
 *  7. cwd 未就绪时目录集合先记下：不建任何流；cwd 就绪后根流 + 目录流一次补齐
 *
 * 运行：node tests/changes-hub-smoke.mjs
 */
import { createChangesHub } from "../src/changes-hub.mjs";

const assert = (cond, message) => {
  if (!cond) throw new Error("FAIL: " + message);
};
const eq = (actual, expected, message) =>
  assert(actual === expected, message + `（actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}）`);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** mock remote：$stream 契约 + 记录 changes 三参（第二参为 WorkspaceLocation）；autoEnd 时每代只发 ready 就结束。 */
function makeRemote({ autoEnd = false } = {}) {
  const calls = [];
  let disposed = 0;
  const remote = {
    $stream: ({ open }) => {
      const controller = new AbortController();
      return {
        async *[Symbol.asyncIterator]() {
          for await (const value of open(controller.signal)) {
            yield { value, accept: () => {} };
          }
        },
        dispose: () => {
          controller.abort();
          disposed += 1;
          return Promise.resolve();
        }
      };
    },
    workspaceFiles: {
      changes: (sessionId, location, signal) => {
        const call = { sessionId, location, signal, closed: false };
        calls.push(call);
        const watchPath = location?.path;
        return {
          async *[Symbol.asyncIterator]() {
            try {
              yield { kind: "ready" };
              if (autoEnd) return;
              yield { kind: "change", change: { absolutePath: watchPath, version: "v1" } };
              await new Promise((resolve, reject) => {
                if (signal?.aborted) {
                  reject(new Error("disposed"));
                  return;
                }
                signal?.addEventListener("abort", () => reject(new Error("disposed")), { once: true });
              });
            } finally {
              call.closed = true;
            }
          }
        };
      }
    }
  };
  return { remote, calls, get disposed() { return disposed; } };
}

const pathsOf = (mock) => mock.calls.map((call) => call.location?.path);
const locationIs = (actual, path, message) => {
  eq(JSON.stringify(actual), JSON.stringify({ path }), message);
  assert(actual !== null && typeof actual === "object" && !Array.isArray(actual), message + "（必须为对象而非裸字符串）");
};

(async () => {
  /* 1. WorkspaceLocation 形态 + location.path=cwd + 共享根流 + 归零 dispose */
  {
    const mock = makeRemote();
    const frames = [];
    const hub = createChangesHub(() => mock.remote, () => "C:/w");
    const off1 = hub.follow("s1", (frame) => frames.push(frame));
    const off2 = hub.follow("s1", (frame) => frames.push(frame));
    await wait(30);
    eq(mock.calls.length, 1, "根流每会话至多一条（两个 follower 共享）");
    eq(mock.calls[0].sessionId, "s1", "changes 首参为 sessionId");
    locationIs(mock.calls[0].location, "C:/w", "changes 第二参为会话 cwd 的 WorkspaceLocation { path }");
    assert(mock.calls[0].signal !== undefined, "changes 第三参为 signal");
    eq(frames.length, 4, "两个 follower 各收两帧");
    off1();
    off2();
    await wait(30);
    assert(mock.disposed >= 1, "最后一个 follower 离开即 dispose");
  }

  /* 2. cwd 未就绪不建流；follow 重读快照就绪即补建 */
  {
    const mock = makeRemote();
    let cwd;
    const hub = createChangesHub(() => mock.remote, () => cwd);
    const off1 = hub.follow("s1", () => {});
    await wait(20);
    eq(mock.calls.length, 0, "cwd 未就绪时不建流");
    cwd = "C:/ready";
    const off2 = hub.follow("s1", () => {});
    await wait(30);
    eq(mock.calls.length, 1, "后续 follow 触发重读快照并补建流");
    locationIs(mock.calls[0].location, "C:/ready", "补建流使用新读到的 cwd");
    off1();
    off2();
    await wait(20);
    assert(mock.disposed >= 1, "补建后的流归零 dispose");
  }

  /* 3. 流结束且仍有 follower → 2s 后重启一次（watchPath 仍取 cwd） */
  {
    const mock = makeRemote({ autoEnd: true });
    const hub = createChangesHub(() => mock.remote, () => "C:/w");
    const off = hub.follow("s1", () => {});
    await wait(60);
    eq(mock.calls.length, 1, "首代流建立");
    await wait(2300);
    assert(mock.calls.length >= 2, "流结束后 2s 重启重建（got " + mock.calls.length + "）");
    locationIs(mock.calls[1].location, "C:/w", "重启流仍使用 cwd");
    assert(mock.calls[1].signal !== mock.calls[0].signal, "重启使用新的 generation signal");
    off();
    await wait(20);
  }

  /* 4. remote 缺席不抛错；disposeAll 全部释放 */
  {
    const hub = createChangesHub(() => null, () => "C:/w");
    const off = hub.follow("s1", () => {});
    assert(typeof off === "function", "remote 缺席时 follow 仍返回退订函数");
    off();

    const mock = makeRemote();
    const hub2 = createChangesHub(() => mock.remote, () => "C:/w");
    hub2.follow("s2", () => {});
    await wait(20);
    eq(mock.calls.length, 1, "远端可用时建流");
    hub2.disposeAll();
    await wait(20);
    assert(mock.disposed >= 1, "disposeAll 释放全部流");
  }

  /* 5. 多目录聚合：根流 + 展开目录流；根/等价路径去重；帧分发；收起释放目录流 */
  {
    const mock = makeRemote();
    const frames = [];
    const hub = createChangesHub(() => mock.remote, () => "C:/w");
    const off = hub.follow("s1", (frame) => frames.push(frame));
    await wait(20);
    eq(mock.calls.length, 1, "follow 先建根流");
    hub.setExpandedDirs("s1", "tab1:bookmarks", ["C:/w", "C:/w/sub", "C:/w/sub/deep/", "C:/w/sub"]);
    await wait(40);
    eq(mock.calls.length, 3, "根流 + 两个展开目录流（根与等价子路径去重）");
    eq(
      pathsOf(mock).join("|"),
      "C:/w|C:/w/sub|C:/w/sub/deep/",
      "根流优先，展开目录按路径排序且等价路径只开一条"
    );
    locationIs(mock.calls[0].location, "C:/w", "根流第二参为 WorkspaceLocation");
    locationIs(mock.calls[1].location, "C:/w/sub", "展开目录流第二参为 WorkspaceLocation");
    eq(frames.length, 6, "三个流各两帧均分发给 follower");
    hub.setExpandedDirs("s1", "tab1:bookmarks", ["C:/w", "C:/w/sub"]);
    await wait(30);
    const deep = mock.calls.find((c) => c.location?.path === "C:/w/sub/deep/");
    assert(deep.closed, "收起目录即释放对应目录流");
    assert(!mock.calls.find((c) => c.location?.path === "C:/w").closed, "根流保留");
    eq(mock.calls.length, 3, "释放目录流不重建其他流");
    off();
    await wait(30);
    assert(mock.calls.every((c) => c.closed), "最后 follower 离开释放根流与全部目录流");
    eq(mock.disposed, 3, "每一条流各 dispose 一次");
  }

  /* 6. owner 共享：两个书签 tab owner 发布同一目录只留一条流；最后一个持有者撤销才释放 */
  {
    const mock = makeRemote();
    const hub = createChangesHub(() => mock.remote, () => "C:/w");
    const off = hub.follow("s1", () => {});
    await wait(20);
    hub.setExpandedDirs("s1", "tab1:bookmarks", ["C:/w/sub"]);
    await wait(20);
    hub.setExpandedDirs("s1", "tab2:bookmarks", ["C:\\w\\sub", "C:/w/bm"]);
    await wait(30);
    eq(mock.calls.length, 3, "两个 owner 的同一目录只建一条流（root+sub+bm）");
    const sub = mock.calls.find((c) => c.location?.path === "C:/w/sub");
    assert(sub !== undefined, "共享目录流只开一次（保留首个 owner 的 watchPath）");
    assert(!sub.closed, "共享目录流处于打开状态");
    hub.setExpandedDirs("s1", "tab1:bookmarks", []);
    await wait(30);
    eq(mock.calls.length, 3, "撤销一个 owner 不重建流");
    assert(!sub.closed, "另一 owner 仍持有目录时流保留");
    hub.setExpandedDirs("s1", "tab2:bookmarks", []);
    await wait(30);
    assert(sub.closed, "最后一个 owner 撤销后释放共享目录流");
    assert(mock.calls.find((c) => c.location?.path === "C:/w/bm").closed, "tab2 独占目录流随撤销释放");
    assert(!mock.calls.find((c) => c.location?.path === "C:/w").closed, "根流不随目录撤销而关闭");
    off();
    await wait(30);
    assert(mock.calls.every((c) => c.closed), "归零释放全部");
  }

  /* 7. cwd 未就绪时目录集合先记下：不建流；就绪后一次补齐根流 + 目录流 */
  {
    const mock = makeRemote();
    let cwd;
    const hub = createChangesHub(() => mock.remote, () => cwd);
    const off1 = hub.follow("s1", () => {});
    await wait(20);
    hub.setExpandedDirs("s1", "tab1:bookmarks", ["C:/w/sub"]);
    await wait(20);
    eq(mock.calls.length, 0, "cwd 未就绪时根流与目录流都不建");
    cwd = "C:/w";
    const off2 = hub.follow("s1", () => {});
    await wait(30);
    eq(pathsOf(mock).sort().join(","), "C:/w,C:/w/sub", "cwd 就绪后补齐根流与已发布的目录流");
    off1();
    off2();
    await wait(30);
    assert(mock.calls.every((c) => c.closed), "归零释放根流与目录流");
  }

  console.log("\nALL CHANGES-HUB SMOKE TESTS PASSED");
  process.exit(0);
})().catch((error) => {
  console.error("SMOKE FAILED:", error.message);
  process.exit(1);
});
