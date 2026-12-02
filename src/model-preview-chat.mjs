/**
 * model-preview-chat.mjs — 会话内模型快捷入口的纯逻辑（无 React / 无 DOM，
 * node 直接可测）。
 *
 * 官方契约（0.2.2-rc.5 前端源码实读；design「实施修订」记录）：
 *  - `conversation.chat.turnTail`（list · session）：owner = `{turn, seq, openFile}`
 *    （`dsh-client-ui-chat/src/client/contract/slots.ts`）。本轮产出文件不在 owner
 *    里，而在 `turn.data.get('deliverables')`——官方 deliverables Definition 发布的
 *    `{produced, presented, changes}`（`turn-deliverables.ts`）。槽位注释说的
 *    「closing sequence」只以 `seq` 下发，正文要经 ChatSnapshot 的 turn-tail 节点
 *    读（`closingTextOf`）。因此模型来源 = produced + presented + 正文显式写出的
 *    模型路径。
 *  - `deliverables.file.actions`（list · session）：owner = `{actionUrl, available,
 *    pending, onAction}`（`file-actions.ts`），**不带文件路径**；actionUrl 形如
 *    `present.open?sessionId=..&seq=..&index=..`，路径用同一 presented 事件坐标经
 *    ChatSnapshot 的 turn 数据反查（`presentedPathAt`）。
 *
 * 本模块只做数据推导；点击/剪贴板/toast 在 model-preview-chat.jsx。
 */
import { MODEL_EXTENSIONS, isModelExtension, modelExtensionOf } from "./model-preview-shared.mjs";
import { fileAddressFor, joinWorkspacePath, pathPartsOf } from "./workspace-path.mjs";

/** 单 Turn 模型条上限；超出折叠为「+N」。 */
export const MODEL_TAIL_LIMIT = 8;

/**
 * 注入面整体守卫：扩展名常量缺失/为空时本能力不注册（one 提案未就位的等效形态）。
 * @param {readonly string[]=} extensions 扩展名清单（默认取共享常量）。
 * @returns {boolean} 常量可用则为 true。
 */
export function modelEntriesAvailable(extensions = MODEL_EXTENSIONS) {
  return (
    Array.isArray(extensions) &&
    extensions.length > 0 &&
    extensions.every((extension) => typeof extension === "string" && extension !== "")
  );
}

/**
 * 会话内入口（turnTail 模型条 + 交付卡片动作）的注册决策：3D 渲染器就位与
 * 扩展名常量可用缺一不可——任一不满足即整体不注册，杜绝半失效入口。
 * @param {{rendererReady?: boolean, extensions?: readonly string[]}=} options
 * @returns {{enabled: boolean, reason: ''|'renderer'|'constants'}}
 */
export function inChatModelEntriesDecision({ rendererReady, extensions = MODEL_EXTENSIONS } = {}) {
  if (rendererReady !== true) return { enabled: false, reason: "renderer" };
  if (!modelEntriesAvailable(extensions)) return { enabled: false, reason: "constants" };
  return { enabled: true, reason: "" };
}

/**
 * 条目路径归一化：分隔符 `\`→`/`、剥 `./` 前缀、折叠 `/./` 段、盘符大写、
 * 相对路径经 cwd 拼为绝对形态（UNC 与 `..` 段保持原样）。
 * @param {string|undefined} cwd 会话工作区（绝对路径，可缺省）。
 * @param {string} path 原始路径（绝对或相对、两种分隔符均可）。
 * @returns {string} 归一化路径；空输入返回空串。
 */
export function normalizeModelEntryPath(cwd, path) {
  if (typeof path !== "string") return "";
  let text = path.trim().replace(/\\/g, "/").replace(/^(?:\.\/)+/u, "");
  if (text === "") return "";
  text = text.replace(/\/\.(?=\/|$)/gu, "").replace(/^([a-z]):\//u, (_, drive) => `${drive.toUpperCase()}:/`);
  return joinWorkspacePath(cwd, text);
}

/** 正文里先剔除 URL（http/data/blob/file/dsh-resource），避免把远端地址当本地模型。 */
const URL_PATTERN = /\b(?:https?|data|blob|file|dsh-resource):\/\/\S+/giu;

/**
 * 正文里的模型路径候选：文本 / markdown 链接 / 行内代码里的 `*.glb` 等。
 * 只认完整后缀（后面不再接字母数字下划线），排除 URL 与纯扩展名。
 */
const MODEL_PATH_PATTERN =
  /(?:[A-Za-z]:)?(?:[^\s:：，。；、"'`<>|*?[\]{}()]+[\\/])*[^\s:：，。；、"'`<>|*?[\]{}()]+\.(?:glb|gltf|obj|stl|ply)(?![A-Za-z0-9_])/giu;

/**
 * 从一段正文（通常是 closing 助手消息的 text 块）里提取模型路径候选。
 * @param {string} text 正文。
 * @returns {string[]} 按出现顺序的候选路径（未归一化，调用方去重）。
 */
export function modelPathsInText(text) {
  if (typeof text !== "string" || text === "") return [];
  const cleaned = text.replace(URL_PATTERN, " ");
  const paths = [];
  for (const match of cleaned.matchAll(MODEL_PATH_PATTERN)) {
    const value = match[0];
    if (typeof value === "string" && value !== "") paths.push(value);
  }
  return paths;
}

/**
 * 汇总一个 Turn 的模型文件（produced → presented → closing 正文），按归一化路径
 * 去重、截断到上限。
 * @param {object} options
 * @param {{produced?: readonly {path?: unknown}[], presented?: readonly {path?: unknown}[]}=} options.deliverables 官方 deliverables turn data。
 * @param {string=} options.closingText closing 助手消息正文。
 * @param {string=} options.cwd 会话工作区。
 * @param {number=} options.limit 条目上限（默认 MODEL_TAIL_LIMIT）。
 * @returns {{entries: {path: string, name: string, extension: string, source: string}[], total: number, hidden: number}}
 */
export function collectTurnModelFiles({ deliverables, closingText, cwd, limit = MODEL_TAIL_LIMIT } = {}) {
  const entries = [];
  const seen = new Set();
  const add = (rawPath, source) => {
    const path = normalizeModelEntryPath(cwd, rawPath);
    if (path === "" || seen.has(path)) return;
    const extension = modelExtensionOf(path);
    if (!isModelExtension(extension)) return;
    seen.add(path);
    entries.push({ path, name: pathPartsOf(path).name, extension, source });
  };

  const produced = Array.isArray(deliverables?.produced) ? deliverables.produced : [];
  for (const item of produced) add(item?.path, "produced");
  const presented = Array.isArray(deliverables?.presented) ? deliverables.presented : [];
  for (const item of presented) add(item?.path, "presented");
  for (const path of modelPathsInText(closingText)) add(path, "closing");

  const cap = Number.isFinite(limit) && limit >= 0 ? Math.floor(limit) : MODEL_TAIL_LIMIT;
  const shown = entries.slice(0, cap);
  return { entries: shown, total: entries.length, hidden: Math.max(0, entries.length - shown.length) };
}

/**
 * 读一个 Turn 的 closing 助手正文（turn-tail 节点的 text 块，按顺序拼接）。
 * 防御性读取：快照/节点/块缺失都返回空串。
 * @param {{locations?: {getTurn?: Function}, nodes?: {get?: Function}}=} snapshot ChatSnapshot。
 * @param {number|undefined} turn Turn 号。
 * @returns {string} 拼接后的正文；无 closing 时为空串。
 */
export function closingTextOf(snapshot, turn) {
  if (!Number.isSafeInteger(turn)) return "";
  const keys = snapshot?.locations?.getTurn?.(turn);
  if (!keys || typeof keys.length !== "number") return "";
  for (let index = keys.length - 1; index >= 0; index -= 1) {
    const node = snapshot?.nodes?.get?.(keys[index]);
    if (node?.kind !== "turn-tail") continue;
    const blocks = node?.data?.closing?.blocks;
    if (!Array.isArray(blocks)) continue;
    return blocks
      .filter((block) => block?.kind === "text" && typeof block.text === "string")
      .map((block) => block.text)
      .join("\n");
  }
  return "";
}

/**
 * 解析交付卡片动作 URL（`present.open?sessionId=..&seq=..&index=..`）的事件坐标。
 * @param {string} actionUrl owner 下发的动作路由。
 * @returns {{sessionId: string, seq: number, index: number}|null} 缺任一合法字段返回 null。
 */
export function presentedCoordinates(actionUrl) {
  if (typeof actionUrl !== "string") return null;
  const at = actionUrl.indexOf("?");
  if (at < 0) return null;
  let params;
  try {
    params = new URLSearchParams(actionUrl.slice(at + 1));
  } catch {
    return null;
  }
  const sessionId = params.get("sessionId");
  const seq = Number(params.get("seq"));
  const index = Number(params.get("index"));
  if (typeof sessionId !== "string" || sessionId === "") return null;
  if (!Number.isSafeInteger(seq) || seq < 0) return null;
  if (!Number.isSafeInteger(index) || index < 0) return null;
  return { sessionId, seq, index };
}

/**
 * 在 ChatSnapshot 的 turn 数据里按 presented 事件坐标反查文件路径。
 * @param {{timeline?: {turns?: Map<number, unknown>}}=} snapshot ChatSnapshot。
 * @param {number} seq presented 事件序号。
 * @param {number} index 事件内原始文件下标。
 * @returns {string|null} 声明路径；查不到返回 null（宁缺勿错）。
 */
export function presentedPathAt(snapshot, seq, index) {
  const turns = snapshot?.timeline?.turns;
  if (!turns || typeof turns.values !== "function") return null;
  for (const turn of turns.values()) {
    if (typeof turn?.data?.get !== "function") continue;
    const presented = turn.data.get("deliverables")?.presented;
    if (!Array.isArray(presented)) continue;
    for (const file of presented) {
      if (file?.seq === seq && file?.index === index && typeof file.path === "string" && file.path !== "") {
        return file.path;
      }
    }
  }
  return null;
}

/**
 * 打开官方 3D 预览页：`fileAddressFor(sessionId, cwd, path)` + `openResource`。
 * 不携带行号等文本语义参数（3D 渲染器由 one 提案的扩展名注册自动选中）。
 * @param {{openResource?: Function}|undefined} sidebarRight 官方 sidebarRight face。
 * @param {string} sessionId 会话 id。
 * @param {string|undefined} cwd 会话工作区。
 * @param {string} path 文件路径（绝对或相对）。
 * @returns {{ok: true, address: string}|{ok: false, reason: 'unavailable'|'invalid'|'error', message?: string}}
 */
export function openModelPreviewAddress(sidebarRight, sessionId, cwd, path) {
  if (!sidebarRight || typeof sidebarRight.openResource !== "function") {
    return { ok: false, reason: "unavailable" };
  }
  if (typeof sessionId !== "string" || sessionId === "") return { ok: false, reason: "invalid" };
  if (typeof path !== "string" || path === "") return { ok: false, reason: "invalid" };
  const address = fileAddressFor(sessionId, cwd, path);
  try {
    sidebarRight.openResource(address);
    return { ok: true, address };
  } catch (error) {
    return { ok: false, reason: "error", message: String(error?.message ?? error) };
  }
}
