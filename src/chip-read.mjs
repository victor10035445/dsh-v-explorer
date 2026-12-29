/**
 * chip-read.mjs — 引用 chip 的 workspaceFiles Remote 读取形态（纯逻辑，node 可测）。
 *
 * 0.4.0-rc.1 生成 Remote 形态（dsh-api-workspace-files README / typert.remote-client）：
 *  - `stat(sessionId, { path }, signal)`（WorkspaceLocation，三参）
 *  - `read(sessionId, { path }, range, signal)`，range = { offset, limit }（行号 1 基）
 *  location 经共享 workspaceLocation helper 构造；path 为经 cwd join 的绝对路径。
 *
 * `readRange` 单点封装双形态分支：
 *  1. 首选 `{offset, limit}` + signal；宿主仍接受 limit 时保持行窗行为。
 *  2. 宿主拒绝/抛错，或忽略了 limit（返回文本行数 > 请求 limit）时，回退为
 *     `{offset}` 首窗读段 + 前端截行 + 首窗字节上限守护（按行边界截断并标记）。
 *     若 limit 被忽略，首窗响应本身就是 `{offset}` 读段，直接原地截行不再重发。
 *
 * 字节上限沿用 model-preview 的分窗常量（2 MiB，宿主 workspace-files maxBytes 默认值）。
 */
import { joinWorkspacePath, workspaceLocation } from "./workspace-path.mjs";
import { MODEL_CHUNK_BYTES } from "./model-preview-shared.mjs";

/** 首窗字节上限：沿用 model-preview 的 2 MiB 分窗常量。 */
export const CHIP_RANGE_BYTE_LIMIT = MODEL_CHUNK_BYTES;

const encoder = new TextEncoder();

function utf8Bytes(text) {
  return encoder.encode(String(text ?? "")).byteLength;
}

/** AbortError 判定（fetch / Remote 取消的常见形态）。 */
export function isAbortError(error) {
  return error?.name === "AbortError" || error?.code === "ABORT_ERR";
}

function abortError() {
  if (typeof DOMException === "function") return new DOMException("Aborted", "AbortError");
  const error = new Error("Aborted");
  error.name = "AbortError";
  return error;
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw abortError();
}

/** RemoteFailure → Error（保留 code 与 details，chip 降级路径据此判目录）。 */
function failureError(failure) {
  const code = typeof failure?.code === "string" ? failure.code : undefined;
  const error = new Error(failure?.message ?? code ?? "read failed");
  if (code !== undefined) error.code = code;
  if (failure?.details !== undefined) error.details = failure.details;
  return error;
}

async function readPage(remote, sessionId, abs, range, signal) {
  const result = await remote.read(sessionId, workspaceLocation(abs), range, signal);
  if (!result?.ok) throw failureError(result?.error);
  return result.value ?? {};
}

/** 宿主报告的页行数（缺 lines 字段时按文本估算，供 limit 忽略判定）。 */
export function pageLineCount(value) {
  if (typeof value?.lines === "number" && Number.isFinite(value.lines)) return Math.max(0, Math.trunc(value.lines));
  const text = typeof value?.text === "string" ? value.text : "";
  if (text === "") return 0;
  return text.split("\n").length;
}

/**
 * 从一页文本切出目标区间行（1 基行号自算）。
 * `lineCount` 为宿主报告的行数（0 表示 offset 越过文件末行，避免凭空造一行）。
 */
export function rangeLinesOf(text, start, end, lineCount) {
  const raw = String(text ?? "").split("\n");
  const pageLines =
    typeof lineCount === "number" && Number.isFinite(lineCount)
      ? Math.max(0, Math.min(raw.length, Math.trunc(lineCount)))
      : raw.length;
  const lines = [];
  for (let i = 0; i < pageLines && start.line + i <= end.line; i++) {
    lines.push({ n: start.line + i, t: raw[i] });
  }
  return lines;
}

/**
 * 首窗字节上限守护：按行边界截断（超上限的行整行舍弃并标记 truncated），
 * 不把超大文件整段读入/渲染。行间 `\n` 计入字节。
 * @returns {{lines: Array<{n:number,t:string}>, truncated: boolean}}
 */
export function clipRangeLines(lines, byteLimit = CHIP_RANGE_BYTE_LIMIT) {
  const cap = Number.isFinite(byteLimit) && byteLimit >= 0 ? Math.trunc(byteLimit) : CHIP_RANGE_BYTE_LIMIT;
  const kept = [];
  let used = 0;
  let truncated = false;
  for (const line of lines) {
    const size = utf8Bytes(line.t) + (kept.length > 0 ? 1 : 0);
    if (used + size > cap) {
      truncated = true;
      break;
    }
    kept.push(line);
    used += size;
  }
  return { lines: kept, truncated };
}

function finishPage(value, start, end, signal, byteLimit) {
  throwIfAborted(signal);
  const text = typeof value?.text === "string" ? value.text : "";
  const eof = value?.eof !== false;
  const lineCount = typeof value?.lines === "number" && Number.isFinite(value.lines) ? value.lines : undefined;
  const lines = rangeLinesOf(text, start, end, lineCount);
  if (lines.length === 0 && eof && text === "") {
    const error = new Error("line out of range");
    error.code = "workspace-file/line-out-of-range";
    throw error;
  }
  const clipped = clipRangeLines(lines, byteLimit);
  return { lines: clipped.lines, eof, truncated: clipped.truncated };
}

/**
 * 读引用目标行区间。
 * @param {object} options
 * @param {object} options.remote workspaceFiles Remote（read 面）
 * @param {string} options.sessionId 会话 id
 * @param {string} options.cwd 会话工作目录
 * @param {string} options.rel 工作区相对路径
 * @param {{line:number}} options.start 起始点（1 基）
 * @param {{line:number}} options.end 结束点（1 基闭区间）
 * @param {AbortSignal=} options.signal 校验批次级取消信号
 * @param {number=} options.byteLimit 首窗字节上限（默认 CHIP_RANGE_BYTE_LIMIT）
 * @returns {Promise<{lines: Array<{n:number,t:string}>, eof: boolean, truncated: boolean}>}
 */
export async function readRange({ remote, sessionId, cwd, rel, start, end, signal, byteLimit = CHIP_RANGE_BYTE_LIMIT }) {
  if (!remote || typeof remote.read !== "function") throw new Error("remote unavailable");
  const abs = joinWorkspacePath(cwd, rel);
  const offset = Math.max(1, Math.trunc(Number(start?.line)) || 1);
  const limit = Math.max(1, Math.trunc(Number(end?.line) - Number(start?.line) + 1) || 1);
  throwIfAborted(signal);

  let value = null;
  try {
    value = await readPage(remote, sessionId, abs, { offset, limit }, signal);
    if (pageLineCount(value) <= limit) {
      /* 行窗被宿主遵守：保持既有行为 */
      return finishPage(value, start, end, signal, byteLimit);
    }
    /* limit 被忽略：这一页本身就是 {offset} 首窗读段，回退为本地截行 + 字节守护 */
  } catch (error) {
    if (signal?.aborted || isAbortError(error)) throw signal?.aborted && !isAbortError(error) ? abortError() : error;
    value = null;
  }

  if (value === null) {
    throwIfAborted(signal);
    try {
      value = await readPage(remote, sessionId, abs, { offset }, signal);
    } catch (error) {
      if (signal?.aborted || isAbortError(error)) throw signal?.aborted && !isAbortError(error) ? abortError() : error;
      throw error;
    }
  }
  return finishPage(value, start, end, signal, byteLimit);
}

/**
 * 目录判定（文件行数为 0 / 读取失败时补一次 stat）。
 * 0.4.0-rc.1 的 stat 对目录返回 workspace-file/not-regular-file + details.kind="directory"；
 * 旧形态若带 value.type === "directory" 也兼容。
 * @param {object} options
 * @param {object} options.remote workspaceFiles Remote（stat 面）
 * @param {string} options.sessionId
 * @param {string} options.cwd
 * @param {string} options.rel
 * @param {AbortSignal=} options.signal
 * @returns {Promise<boolean>}
 */
export async function isDirectory({ remote, sessionId, cwd, rel, signal }) {
  try {
    const result = await remote?.stat?.(sessionId, workspaceLocation(joinWorkspacePath(cwd, rel)), signal);
    if (result?.ok) return result.value?.type === "directory";
    const failure = result?.error;
    return failure?.code === "workspace-file/not-regular-file" && failure?.details?.kind === "directory";
  } catch {
    return false;
  }
}
