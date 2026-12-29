/**
 * chip-read 冒烟测试（引用 chip 读取对齐 0.4.0-rc.1 workspaceFiles WorkspaceLocation 形态）：
 *  1. readRange 首选 `{offset, limit}` + signal（1 基 offset）并在行窗被遵守时保持行为
 *  2. limit 被忽略（返回行数 > 请求 limit）→ 原地截行，不重发
 *  3. 首选失败/抛错 → 回退 `{offset}` 读段截行 + 首窗字节上限守护（按行边界截断并标记）
 *  4. 双失败 → 错误传播；行越界 → workspace-file/line-out-of-range；中止不触发回退
 *  5. isDirectory 的 stat(sessionId, { path }, signal)，目录判定（not-regular-file + details.kind）
 *
 * 运行：node tests/chip-read-smoke.mjs
 */
import {
  CHIP_RANGE_BYTE_LIMIT,
  clipRangeLines,
  isAbortError,
  isDirectory,
  pageLineCount,
  rangeLinesOf,
  readRange
} from "../src/chip-read.mjs";
import { MODEL_CHUNK_BYTES } from "../src/model-preview-shared.mjs";
import { joinWorkspacePath } from "../src/workspace-path.mjs";

const assert = (cond, message) => {
  if (!cond) throw new Error("FAIL: " + message);
};
const eq = (actual, expected, message) =>
  assert(actual === expected, message + `（actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}）`);

const SESSION = "s1";
const CWD = "C:/w";
const REL = "src/app.py";
const ABS = joinWorkspacePath(CWD, REL);

const okPage = (text, lines, eof = true) => ({ ok: true, value: { text, lines, eof } });

/* 1. 首选 {offset, limit} + signal */
{
  const calls = [];
  const signal = new AbortController().signal;
  const remote = {
    read: async (...args) => {
      calls.push(args);
      return okPage("l2\nl3", 2);
    }
  };
  const result = await readRange({ remote, sessionId: SESSION, cwd: CWD, rel: REL, start: { line: 2 }, end: { line: 3 }, signal });
  eq(calls.length, 1, "首选一次 read");
  eq(calls[0][0], SESSION, "read 首参 sessionId");
  eq(JSON.stringify(calls[0][1]), JSON.stringify({ path: ABS }), "read 第二参为 WorkspaceLocation { path: 绝对路径 }");
  eq(JSON.stringify(calls[0][2]), JSON.stringify({ offset: 2, limit: 2 }), "read 第三参 1 基 {offset, limit}");
  eq(calls[0][3], signal, "read 第四参 signal");
  eq(JSON.stringify(result.lines), JSON.stringify([{ n: 2, t: "l2" }, { n: 3, t: "l3" }]), "行窗按目标区间返回");
  eq(result.eof, true, "eof 透传");
  eq(result.truncated, false, "未截断");
}

/* 2. limit 被忽略：返回行数 > limit → 截行，不再重发 */
{
  const calls = [];
  const remote = {
    read: async (...args) => {
      calls.push(args);
      return okPage("l1\nl2\nl3\nl4", 4);
    }
  };
  const result = await readRange({ remote, sessionId: SESSION, cwd: CWD, rel: REL, start: { line: 1 }, end: { line: 2 } });
  eq(calls.length, 1, "limit 被忽略时不重发第二请求");
  eq(JSON.stringify(calls[0][2]), JSON.stringify({ offset: 1, limit: 2 }), "仍首选 {offset, limit}");
  eq(result.lines.length, 2, "前端截到请求行数");
  eq(result.lines[0].t, "l1", "首行");
  eq(result.lines[1].t, "l2", "末行");
  eq(result.truncated, false, "行窗截行不是字节截断");
}

/* 3. 字节上限守护：按行边界截断并标记 */
{
  eq(CHIP_RANGE_BYTE_LIMIT, MODEL_CHUNK_BYTES, "字节上限沿用 model-preview 分窗常量");
  eq(CHIP_RANGE_BYTE_LIMIT, 2 * 1024 * 1024, "首窗上限 2 MiB");
  const calls = [];
  const remote = {
    read: async (...args) => {
      calls.push(args);
      if (calls.length === 1) return { ok: false, error: { code: "gateway/bad-request", message: "limit unknown" } };
      return okPage("aaaa\nbbbb\ncccc", 3);
    }
  };
  const result = await readRange({
    remote,
    sessionId: SESSION,
    cwd: CWD,
    rel: REL,
    start: { line: 1 },
    end: { line: 3 },
    byteLimit: 9
  });
  eq(calls.length, 2, "首选失败后回退 {offset}");
  eq(JSON.stringify(calls[0][2]), JSON.stringify({ offset: 1, limit: 3 }), "首选 range");
  eq(JSON.stringify(calls[1][2]), JSON.stringify({ offset: 1 }), "回退 range 只有 offset");
  eq(result.lines.length, 2, "9 字节只容前两行（4+1+4）");
  eq(result.lines[1].t, "bbbb", "末行完整（不切行内）");
  eq(result.truncated, true, "超字节上限标记截断");
}

/* 4. 首选抛错也回退；双失败错误传播；行越界；中止不回退 */
{
  const calls = [];
  const remote = {
    read: async (...args) => {
      calls.push(args);
      if (calls.length === 1) throw new Error("typert validation rejected limit");
      return okPage("only", 1);
    }
  };
  const result = await readRange({ remote, sessionId: SESSION, cwd: CWD, rel: REL, start: { line: 3 }, end: { line: 4 } });
  eq(calls.length, 2, "首选抛错后回退 {offset}");
  eq(JSON.stringify(calls[1][2]), JSON.stringify({ offset: 3 }), "回退 offset=start.line");
  eq(result.lines.length, 1, "回退页按目标区间截行");
  eq(result.lines[0].n, 3, "行号自算");
  eq(result.lines[0].t, "only", "行文本");

  const bothFail = {
    read: async (...args) =>
      args.length === 3 && args[2].limit !== undefined && args[2].limit !== 1
        ? { ok: false, error: { code: "gateway/bad-request", message: "limit unsupported" } }
        : { ok: false, error: { code: "workspace-file/not-found", message: "gone" } }
  };
  let failed = null;
  try {
    await readRange({ remote: bothFail, sessionId: SESSION, cwd: CWD, rel: REL, start: { line: 1 }, end: { line: 1 } });
  } catch (error) {
    failed = error;
  }
  eq(failed?.code, "workspace-file/not-found", "双失败抛回退失败的错误码");
  eq(failed?.message, "gone", "双失败错误消息");

  let outOfRange = null;
  try {
    await readRange({
      remote: { read: async () => okPage("", 0, true) },
      sessionId: SESSION,
      cwd: CWD,
      rel: REL,
      start: { line: 99 },
      end: { line: 99 }
    });
  } catch (error) {
    outOfRange = error;
  }
  eq(outOfRange?.code, "workspace-file/line-out-of-range", "offset 越过文件末行");

  const abortCalls = [];
  const controller = new AbortController();
  controller.abort();
  let aborted = null;
  try {
    await readRange({
      remote: { read: async (...args) => { abortCalls.push(args); return okPage("x", 1); } },
      sessionId: SESSION,
      cwd: CWD,
      rel: REL,
      start: { line: 1 },
      end: { line: 1 },
      signal: controller.signal
    });
  } catch (error) {
    aborted = error;
  }
  eq(abortCalls.length, 0, "已中止不发起 read");
  assert(isAbortError(aborted), "中止抛 AbortError");

  const fallbackCalls = [];
  let abortedDuring = null;
  try {
    await readRange({
      remote: {
        read: async (...args) => {
          fallbackCalls.push(args);
          throw new DOMException("Aborted", "AbortError");
        }
      },
      sessionId: SESSION,
      cwd: CWD,
      rel: REL,
      start: { line: 1 },
      end: { line: 1 }
    });
  } catch (error) {
    abortedDuring = error;
  }
  eq(fallbackCalls.length, 1, "AbortError 不触发回退");
  assert(isAbortError(abortedDuring), "AbortError 原样传播");
}

/* 5. 行集/字节工具 + isDirectory WorkspaceLocation stat */
{
  eq(rangeLinesOf("", { line: 1 }, { line: 1 }, 0).length, 0, "lines=0 不造空行");
  eq(rangeLinesOf("", { line: 1 }, { line: 1 }, 1).length, 1, "一个空行页可区分");
  eq(pageLineCount({ text: "a\nb", lines: 2 }), 2, "宿主 lines 优先");
  eq(pageLineCount({ text: "a\nb" }), 2, "无 lines 字段按文本估算");
  const clipped = clipRangeLines([{ n: 1, t: "大于上限的单行" }], 2);
  eq(clipped.lines.length, 0, "单行超上限被整行舍弃");
  eq(clipped.truncated, true, "单行超上限标记截断");

  const statCalls = [];
  const signal = new AbortController().signal;
  const statRemote = {
    stat: async (...args) => {
      statCalls.push(args);
      return { ok: false, error: { code: "workspace-file/not-regular-file", details: { kind: "directory" } } };
    }
  };
  eq(
    await isDirectory({ remote: statRemote, sessionId: SESSION, cwd: CWD, rel: "src", signal }),
    true,
    "stat 失败 details.kind=directory → 目录"
  );
  eq(statCalls.length, 1, "目录判定调用 stat");
  eq(statCalls[0][0], SESSION, "stat 首参 sessionId");
  eq(JSON.stringify(statCalls[0][1]), JSON.stringify({ path: joinWorkspacePath(CWD, "src") }), "stat 第二参为 WorkspaceLocation { path: 绝对路径 }");
  eq(statCalls[0][2], signal, "stat 第三参 signal");
  eq(statCalls[0].length, 3, "stat 恰三参");

  const other = await isDirectory({
    remote: { stat: async () => ({ ok: false, error: { code: "workspace-file/not-found" } }) },
    sessionId: SESSION,
    cwd: CWD,
    rel: "missing"
  });
  eq(other, false, "非目录失败 → false");
  const legacy = await isDirectory({
    remote: { stat: async () => ({ ok: true, value: { type: "directory" } }) },
    sessionId: SESSION,
    cwd: CWD,
    rel: "legacy"
  });
  eq(legacy, true, "旧 value.type=directory 兼容");
  eq(await isDirectory({ remote: undefined, sessionId: SESSION, cwd: CWD, rel: REL }), false, "remote 缺席安全 false");
}

console.log("\nALL CHIP-READ SMOKE TESTS PASSED");
process.exit(0);
