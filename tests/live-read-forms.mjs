/**
 * live-read-forms.mjs — V-A3 真机探测：workspaceFiles.read 的 `{offset, limit}`
 * 与 `{offset}` 双形态对照（third-explorer-live-verification 任务 1.2）。
 *
 * 走 0.4.0-rc.1 页面的同一条 HTTP Remote 通道（POST /api/workspaceFiles/read，
 * 浏览器 token 换 cookie 后携带），不依赖浏览器自动化：
 *   node tests/live-read-forms.mjs \
 *     --url "http://127.0.0.1:<port>/?token=<token>" \
 *     --session "session-<id>" \
 *     --file "C:/path/to/lines.txt" \
 *     --offset 10 --limit 5
 *
 * 也可用环境变量 DSH_LIVE_URL / DSH_LIVE_SESSION / DSH_LIVE_FILE。
 * 输出是一份可直接粘贴进 verification.md 的 JSON 证据；脚本只探测与取证，
 * 判定以 verification.md 的人工确认为准。
 */
import { workspaceLocation } from "../src/workspace-path.mjs";

const USAGE = "usage: node tests/live-read-forms.mjs --url <entry-url-with-token> --session <sessionId> --file <absolute-path> [--offset N] [--limit N] [--cookie <cookie>]";

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith("--")) throw new Error(`unexpected argument ${JSON.stringify(token)}\n${USAGE}`);
    const key = token.slice(2);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`missing value for --${key}\n${USAGE}`);
    args[key] = value;
    i += 1;
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const entryUrl = args.url ?? process.env.DSH_LIVE_URL;
const sessionId = args.session ?? process.env.DSH_LIVE_SESSION;
const file = args.file ?? process.env.DSH_LIVE_FILE;
if (!entryUrl || !sessionId || !file) {
  console.error(USAGE);
  process.exit(2);
}
const offset = Number(args.offset ?? 10);
const limit = Number(args.limit ?? 5);
if (!Number.isSafeInteger(offset) || offset < 1) throw new Error("--offset must be a positive integer");
if (!Number.isSafeInteger(limit) || limit < 1) throw new Error("--limit must be a positive integer");
const location = workspaceLocation(file);

const origin = new URL(entryUrl).origin;
let cookie = args.cookie ?? "";
const login = { performed: false, status: null, location: null, cookieNames: [] };

async function loginIfNeeded() {
  if (cookie) return;
  const head = await fetch(entryUrl, { redirect: "manual" });
  login.performed = true;
  login.status = head.status;
  login.location = head.headers.get("location");
  const setCookies = head.headers.getSetCookie?.() ?? [];
  login.cookieNames = setCookies.map((value) => value.split("=")[0]);
  const pairs = setCookies.map((value) => value.split(";")[0]).filter(Boolean);
  if (pairs.length === 0) {
    throw new Error(
      `token exchange returned HTTP ${head.status} without Set-Cookie; pass a fresh entry URL (with ?token=) or --cookie`
    );
  }
  cookie = pairs.join("; ");
}

async function remoteCall(endpoint, requestArgs) {
  const rpcId = crypto.randomUUID();
  const res = await fetch(`${origin}/api/${endpoint}`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ type: "client-request", rpcId, method: endpoint, payload: { args: requestArgs } })
  });
  const text = await res.text();
  let envelope;
  try {
    envelope = JSON.parse(text);
  } catch {
    return { transportStatus: res.status, parseError: true, rawText: text.slice(0, 2000) };
  }
  if (envelope?.type !== "server-response" || envelope?.rpcId !== rpcId) {
    return { transportStatus: res.status, invalidEnvelope: true, rawText: text.slice(0, 2000) };
  }
  return { transportStatus: res.status, result: envelope.result };
}

function summarize(response) {
  if (response.result?.ok === true) {
    const value = response.result.value ?? {};
    const text = typeof value.text === "string" ? value.text : "";
    const lines = text === "" ? [] : text.split("\n");
    return {
      accepted: true,
      value: {
        offset: value.offset,
        lines: value.lines,
        eof: value.eof,
        bytes: value.bytes,
        absolutePath: value.absolutePath,
        textPreview: lines.slice(0, 3),
        returnedLineCount: lines.length
      }
    };
  }
  if (response.result?.ok === false) {
    return { accepted: false, error: response.result.error };
  }
  return { accepted: false, transport: response };
}

await loginIfNeeded();

const withLimitResponse = await remoteCall("workspaceFiles/read", {
  workspaceFileScopeId: sessionId,
  location,
  range: { offset, limit }
});
const offsetOnlyResponse = await remoteCall("workspaceFiles/read", {
  workspaceFileScopeId: sessionId,
  location,
  range: { offset }
});

const withLimit = summarize(withLimitResponse);
const offsetOnly = summarize(offsetOnlyResponse);
const limitAccepted = withLimit.accepted;
const offsetOnlyAccepted = offsetOnly.accepted;
const withLimitLineCount = withLimit.accepted ? withLimit.value.lines : null;
const offsetOnlyLineCount = offsetOnly.accepted ? offsetOnly.value.lines : null;
const limitEffective = limitAccepted
  && typeof withLimitLineCount === "number"
  && withLimitLineCount <= limit
  && (offsetOnlyAccepted ? offsetOnlyLineCount > limit : true);

const report = {
  probe: "V-A3 workspaceFiles.read range forms",
  date: new Date().toISOString(),
  endpoint: `${origin}/api/workspaceFiles/read`,
  auth: { tokenExchange: login },
  sessionId,
  file,
  requested: { offset, limit },
  withLimit: { range: { offset, limit }, ...withLimit },
  offsetOnly: { range: { offset }, ...offsetOnly },
  verdict: {
    limitAccepted,
    limitEffective,
    offsetOnlyAccepted,
    branch: limitAccepted && limitEffective
      ? "host accepts and honors {offset, limit}: keep primary range form"
      : "host rejects or ignores limit: keep {offset} fallback + client-side line clipping"
  }
};
console.log(JSON.stringify(report, null, 2));
