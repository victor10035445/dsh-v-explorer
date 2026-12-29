/**
 * input-facade 形态适配冒烟（specs/composer-integration，2026-09-25 rc.2 修订）：
 *  1. rc.2 形态：conversation.input 是 SessionInputResolver（for(actx) → 会话
 *     facade {setDraft, state}）——解析成功、追加带空格胶水、草稿读取走 state store
 *  2. 旧形态防御：input 本体带 setDraft + snapshot 时仍可用
 *  3. 不可达降级：scope 缺失 / setDraft 缺失 → null（动作层退化复制）
 *  4. 0.4.0-rc.1 官方形态：sessions.binding(sessionId) + ctx.conversation.input.for(binding.ctx)
 *  5. 文件夹 mention 序列化：@rel/、含空白 @"my dir/"（闭合引号）；不可表示路径返回 null
 * 运行：node tests/input-facade-smoke.mjs
 */
import { appendToDraft, readDraft, inputFacade, formatFolderMention } from "../src/input-facade.mjs";

const assert = (cond, message) => {
  if (!cond) throw new Error("FAIL: " + message);
};

/* rc.2 形态的 fake：resolver + 会话 facade + state store。 */
function makeRc2Ctx({ withScope = true, withSetDraft = true } = {}) {
  const store = {
    text: "",
    listeners: new Set(),
    getSnapshot: () => ({ draft: store.text }),
    subscribe: (fn) => {
      store.listeners.add(fn);
      return () => store.listeners.delete(fn);
    }
  };
  const facade = {
    setDraft: withSetDraft ? (text) => {
      store.text = text;
      for (const fn of [...store.listeners]) fn();
    } : undefined,
    state: store /* rc.2 SessionInput.state：SnapshotStore<InputState> */
  };
  const actx = {
    get: (name) => (name === "conversation" ? { input: { for: () => facade } } : undefined)
  };
  return {
    ctx: {
      sessions: {
        scope: (id) => (withScope && id === "s1" ? actx : undefined)
      }
    },
    store
  };
}

/* ── 1. rc.2 resolver 形态 ── */
{
  const { ctx, store } = makeRc2Ctx();
  const facade = inputFacade(ctx, "s1");
  assert(facade !== null, "rc.2 resolver shape must resolve");
  assert(readDraft(ctx, "s1") === "", "empty draft reads as empty string");
  assert(appendToDraft(ctx, "s1", "@a.md") === true, "append to empty draft succeeds");
  assert(store.text === "@a.md", "append writes token, got " + JSON.stringify(store.text));
  assert(appendToDraft(ctx, "s1", "@b.md#1-2") === true, "second append succeeds");
  assert(store.text === "@a.md @b.md#1-2", "append glues with one space, got " + JSON.stringify(store.text));
  assert(facade.state === store, "facade.state is the session state store");
  assert(typeof facade.state.subscribe === "function", "state is subscribable (chips draft mirror)");
}

/* ── 2. 旧形态防御（input 本体带 setDraft + snapshot） ── */
{
  const facade = {
    setDraft: (text) => { facade.snapshot = { draft: text }; },
    snapshot: { draft: "hello" }
  };
  const ctx = { sessions: { scope: (id) => ({ get: (name) => (name === "conversation" ? { input: facade } : undefined) }) } };
  assert(readDraft(ctx, "s1") === "hello", "legacy snapshot.draft reads");
  assert(appendToDraft(ctx, "s1", "@x") === true, "legacy shape append succeeds");
  assert(facade.snapshot.draft === "hello @x", "legacy shape append glues");
}

/* ── 3. 不可达降级 ── */
{
  const { ctx } = makeRc2Ctx({ withScope: false });
  assert(inputFacade(ctx, "s1") === null, "missing scope resolves null");
  const noDraft = makeRc2Ctx({ withSetDraft: false });
  assert(inputFacade(noDraft.ctx, "s1") === null, "facade without setDraft resolves null");
  assert(inputFacade(undefined, "s1") === null, "missing ctx resolves null");
  assert(appendToDraft(makeRc2Ctx({ withScope: false }).ctx, "s1", "@x") === false, "unreachable append reports failure");
}

/* ── 4. 0.4.0-rc.1 官方形态：sessions.binding + 根 conversation.input.for(binding.ctx) ── */
{
  const store = {
    text: "hello",
    getSnapshot() {
      return { draft: store.text };
    }
  };
  const facade = {
    setDraft(text) {
      store.text = text;
    },
    state: store,
    canInsertReferences: () => true
  };
  let receivedScope;
  const binding = { ctx: { marker: "session-scope" }, session: {} };
  const ctx = {
    sessions: {
      binding: (id) => (id === "s1" ? binding : undefined),
      /* scope 缺席：强制走 binding 分支，防止旧分支掩盖新形态 */
      scope: () => {
        throw new Error("scope must not be consulted when binding resolves");
      }
    },
    conversation: {
      input: {
        for: (actx) => {
          receivedScope = actx;
          return facade;
        }
      }
    }
  };
  assert(inputFacade(ctx, "s1") !== null, "binding 形态解析成功");
  assert(receivedScope === binding.ctx, "input.for 收到 binding.ctx");
  assert(readDraft(ctx, "s1") === "hello", "binding 形态读 state.draft");
  assert(appendToDraft(ctx, "s1", "@src/") === true, "binding 形态追加成功");
  assert(store.text === "hello @src/", "binding 形态追加带空格胶水，got " + JSON.stringify(store.text));
  assert(inputFacade(ctx, "missing") === null, "binding 缺席且 scope 抛错 → null（动作层降级）");
}

/* ── 5. 文件夹 mention 序列化（官方 completed chip 形态） ── */
{
  assert(formatFolderMention("src/utils") === "@src/utils/", "普通目录：尾斜杠 mention");
  assert(formatFolderMention("src\\utils\\") === "@src/utils/", "反斜杠与尾斜杠归一");
  assert(formatFolderMention("my dir") === '@"my dir/"', "含空格目录：闭合引号 + 尾斜杠");
  assert(formatFolderMention("my dir/sub") === '@"my dir/sub/"', "含空格嵌套目录");
  assert(formatFolderMention("") === null, "空路径不可表示");
  assert(formatFolderMention(".") === null, "根目录不可表示");
  assert(formatFolderMention("./") === null, "点斜杠根不可表示");
  assert(formatFolderMention('a"b') === null, "内嵌双引号不可表示");
  assert(formatFolderMention("a\u0001b") === null, "控制字符不可表示");
  const { ctx, store } = makeRc2Ctx();
  assert(appendToDraft(ctx, "s1", formatFolderMention("my dir")) === true, "文件夹 mention 追加成功");
  assert(store.text === '@"my dir/"', "文件夹 mention 落草稿原样，got " + JSON.stringify(store.text));
}

console.log("\nALL INPUT-FACADE SMOKE TESTS PASSED");
process.exit(0);
