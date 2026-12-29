/**
 * live-changes-probe.mjs — V-A1/V-A2 真机变更流探针（third-explorer-live-verification 任务 1.3）。
 *
 * 在已打开 DSH 0.4.0-rc.1 页面的浏览器里（经 CDP 复用页面同源 cookie）通过
 * `/api/remote.mux` 打开一条 workspaceFiles/changes 流，等待 `ready` 帧后由
 * 本脚本在本地工作区写入测试文件，收集随后到达的帧并输出 JSON 证据。
 *
 * 前置：一个开启远程调试的浏览器页面停在 DSH Web 页面（如 --remote-debugging-port=9333），
 *       页面已用 entry URL 完成 token 换 cookie 登录。
 *
 * 用法（一次跑一个 watch 路径）：
 *   node tests/live-changes-probe.mjs \
 *     --cdp http://127.0.0.1:9333 \
 *     --session "session-<id>" \
 *     --workspace "C:\\path\\to\\workspace" \
 *     --watch "C:\\path\\to\\workspace" \
 *     --writes "[{\"rel\":\"sub/new.txt\",\"mode\":\"create\"}]"
 *
 * --watch 必须为绝对路径（0.4.0-rc.1 起 changes 第二参为 WorkspaceLocation）。
 * --writes 省略时不做写入场景（仅验证流是否 ready）。
 * 写入模式：create（新建/覆盖）、append、delete。
 */
import { workspaceLocation } from "../src/workspace-path.mjs";

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith("--")) throw new Error(`unexpected argument ${JSON.stringify(token)}`);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`missing value for ${token}`);
    out[token.slice(2)] = value;
    i += 1;
  }
  return out;
}

const USAGE = "usage: node tests/live-changes-probe.mjs --session <id> --workspace <dir> --watch <path> [--cdp http://127.0.0.1:9333] [--writes <json>] [--wait-ms 1600]";
const args = parseArgs(process.argv.slice(2));
const cdp = args.cdp ?? "http://127.0.0.1:9333";
const sessionId = args.session ?? process.env.DSH_LIVE_SESSION;
const workspace = args.workspace;
const watch = args.watch;
if (!sessionId || !workspace || !watch) {
  console.error(USAGE);
  process.exit(2);
}
const location = workspaceLocation(watch);
const { readFileSync } = await import("node:fs");
const writes = args["writes-file"] !== undefined
  ? JSON.parse(readFileSync(args["writes-file"], "utf8"))
  : (args.writes === undefined ? [] : JSON.parse(args.writes));
const waitMs = Number(args.waitMs ?? 1600);
const streamId = args["stream-id"] ?? "live-probe-" + Math.random().toString(36).slice(2, 8);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function connectCdp() {
  const targets = await (await fetch(`${cdp}/json/list`)).json();
  const page = targets.find((t) => t.type === "page" && /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(t.url));
  if (!page) throw new Error("no local DSH page target on " + cdp);
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", () => reject(new Error("CDP websocket error")), { once: true });
  });
  let nextId = 1;
  const pending = new Map();
  ws.addEventListener("message", (event) => {
    const msg = JSON.parse(String(event.data));
    if (!msg.id) return;
    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    if (msg.error) entry.reject(new Error(msg.error.message));
    else entry.resolve(msg.result);
  });
  return {
    page,
    send(method, params = {}) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      });
    },
    close() { try { ws.close(); } catch { /* ignore */ } }
  };
}

async function evaluate(client, expression) {
  const result = await client.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
  if (result.exceptionDetails) {
    throw new Error("page eval failed: " + (result.exceptionDetails.exception?.description ?? result.exceptionDetails.text));
  }
  return result.result?.value;
}

const client = await connectCdp();
await client.send("Runtime.enable");

const startExpression = `(() => {
  window.__liveProbeSockets = window.__liveProbeSockets || {};
  const streamId = ${JSON.stringify(streamId)};
  const watchPath = ${JSON.stringify(watch)};
  const location = ${JSON.stringify(location)};
  const sessionId = ${JSON.stringify(sessionId)};
  const ws = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/api/remote.mux");
  const state = { frames: [], errors: [], closed: false, opened: false, watchPath };
  window.__liveProbeSockets[streamId] = { ws, state };
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("websocket open timeout")), 8000);
    ws.onopen = () => {
      clearTimeout(timer);
      state.opened = true;
      ws.onmessage = (event) => {
        try {
          const message = JSON.parse(event.data);
          if (message.streamId !== streamId) return;
          if (message.type === "item") state.frames.push(message.value);
          else if (message.type === "error") state.errors.push(message.error);
          else if (message.type === "end") state.closed = true;
        } catch (error) { state.errors.push(String(error)); }
      };
      ws.onclose = () => { state.closed = true; };
      ws.send(JSON.stringify({
        type: "open",
        streamId,
        endpoint: "workspaceFiles/changes",
        payload: { args: { workspaceFileScopeId: sessionId, location } }
      }));
      resolve(state);
    };
    ws.onerror = () => { clearTimeout(timer); reject(new Error("websocket open error")); };
  });
})()`;

const initial = await evaluate(client, startExpression);
let readyState = initial;
for (let i = 0; i < 100; i++) {
  readyState = await evaluate(client, `window.__liveProbeSockets[${JSON.stringify(streamId)}]?.state`);
  if (readyState && (readyState.frames.some((frame) => frame.kind === "ready") || readyState.errors.length || readyState.closed)) break;
  await sleep(100);
}

const { mkdirSync, writeFileSync, appendFileSync, unlinkSync, existsSync } = await import("node:fs");
const { dirname, resolve } = await import("node:path");
const written = [];
for (const item of writes) {
  const full = resolve(workspace, item.rel);
  if (item.mode === "create") {
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, item.content ?? "probe\n");
  } else if (item.mode === "append") {
    appendFileSync(full, item.content ?? "probe\n");
  } else if (item.mode === "delete") {
    if (existsSync(full)) unlinkSync(full);
  } else {
    throw new Error("unknown write mode " + JSON.stringify(item.mode));
  }
  written.push({ rel: item.rel, mode: item.mode, path: full });
}
if (writes.length > 0) await sleep(waitMs);

const finalState = await evaluate(client, `(() => {
  const entry = window.__liveProbeSockets[${JSON.stringify(streamId)}];
  if (!entry) return null;
  const state = entry.state;
  try { entry.ws.send(JSON.stringify({ type: "cancel", streamId: ${JSON.stringify(streamId)} })); } catch {}
  try { entry.ws.close(); } catch {}
  delete window.__liveProbeSockets[${JSON.stringify(streamId)}];
  return state;
})()`);

console.log(JSON.stringify({
  probe: "workspaceFiles.changes watch-path / recursion",
  date: new Date().toISOString(),
  cdp,
  page: client.page?.url,
  sessionId,
  watch,
  writes: written,
  readyFrames: readyState?.frames ?? [],
  frames: finalState?.frames ?? [],
  errors: finalState?.errors ?? [],
  closed: finalState?.closed ?? null
}, null, 2));
client.close();
