/**
 * input-facade.mjs — 会话 composer 草稿的官方 facade 读写（composer-integration）。
 * 解析当前会话的 conversation 服务，走 setDraft / state.draft；不依赖 composer DOM 形态。
 *
 * 0.4.0-rc.1 官方形态（dsh-client-ui-reference/src/client/context-menu.ts 实测）：
 *   const binding = ctx.sessions.binding(sessionId)
 *   const input = ctx.conversation.input.for(binding.ctx)
 *   input.state.getSnapshot().draft / input.setDraft(text)
 * 旧/兼容形态（sessions.scope(id).get('conversation').input.for(actx) 与更早的
 * input.actions.setDraft + snapshot）保留防御分支，供测试与旧宿主降级。
 */
import { buildRefToken } from "./ref-shared.mjs";

/** 客户端根 ctx 的模块级引用（apply 时写入；动作层懒取值）。 */
export const ctxRef = { current: null };

/** 从 resolver / facade 对象抽出统一的 {actions, snapshot, state} 形态。 */
function facadeOf(input, actx) {
  if (!input) return null;
  const facade = typeof input.for === "function" ? input.for(actx) : typeof input.actions?.setDraft === "function" ? input.actions : input;
  if (typeof facade?.setDraft !== "function") return null;
  const state = facade.state ?? null;
  const snapshot =
    state && typeof state.getSnapshot === "function" ? state.getSnapshot()
    : (typeof facade.snapshot === "function" ? facade.snapshot() : facade.snapshot);
  return { actions: facade, snapshot, state };
}

/**
 * 解析当前会话的 input facade。
 *
 * rc.2 形态（composer-integration）：`conversation.input` 是 SessionInputResolver
 * ——`for(actx)` 解析出会话 facade（`setDraft` + `state: SnapshotStore<InputState>`，
 * 草稿读 `state.getSnapshot().draft`）。旧形态（`input.actions` / input 本体直接带
 * `setDraft` + `snapshot`）已随 composer 机器改形移除——右键「插入到会话」曾因
 * setDraft 判空失败而恒走"不可达"降级。这里对两种形态都做适配（旧形态仅防御保留）。
 *
 * @returns {{actions, snapshot, state}|null} facade 不可达返回 null（降级路径）
 */
export function inputFacade(ctx, sessionId) {
  if (!ctx || sessionId === undefined || sessionId === null) return null;
  try {
    /* 0.4.0-rc.1 官方路径：根 ctx 的 conversation.input.for(binding.ctx)。 */
    const binding = ctx.sessions?.binding?.(sessionId);
    if (binding?.ctx) {
      /* Cordis 对未在 inject 声明的服务属性访问直接抛错（可选链拦不住）；
       * 这里两路都容错，失败回落到 scope / 旧形态，绝不把整个 facade 判死。 */
      let input;
      try {
        input = ctx.conversation?.input;
      } catch {
        /* undeclared service proxy */
      }
      if (!input) {
        try {
          input = ctx.get?.("conversation")?.input;
        } catch {
          /* service lookup unavailable */
        }
      }
      const facade = facadeOf(input, binding.ctx);
      if (facade) return facade;
    }
    const actx = ctx.sessions?.scope?.(sessionId);
    if (!actx) return null;
    const input = actx.get?.("conversation")?.input;
    return facadeOf(input, actx);
  } catch {
    return null;
  }
}

/** 读当前草稿；facade 不可达返回 null。 */
export function readDraft(ctx, sessionId) {
  const facade = inputFacade(ctx, sessionId);
  if (!facade) return null;
  try {
    return facade.snapshot?.draft ?? "";
  } catch {
    return null;
  }
}

/** 全量重写草稿；成功返回 true。 */
export function writeDraft(ctx, sessionId, text) {
  const facade = inputFacade(ctx, sessionId);
  if (!facade) return false;
  try {
    facade.actions.setDraft(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * 组装一个引用 token（1 基行:列；列不可用时整行粒度）。
 * @param {{rel: string, start?: {line, col?}, end?: {line, col?}}} spec
 */
export function referenceOf(rel, start, end) {
  return buildRefToken({
    path: rel,
    start: start ?? { line: 1, col: 1, wholeLine: true },
    end: end ?? { line: 1, col: 1, wholeLine: true }
  });
}

/** 追加一段文本到当前草稿落尾（等同真实键入的追加语义）。 */
export function appendToDraft(ctx, sessionId, text) {
  const current = readDraft(ctx, sessionId);
  if (current === null) return false;
  const glue = current.length > 0 && !/\s$/.test(current) ? " " : "";
  return writeDraft(ctx, sessionId, current + glue + text);
}

/**
 * 文件夹 mention 文本（与官方已完成的文件夹引用序列化形态一致）：
 *   - 无空白：`@src/utils/`（尾斜杠文件夹语义）
 *   - 含空白：`@"my dir/"`（闭合引号；官方 completed chip 形态）
 * 不可表示的路径（空 / 根 / 控制字符 / 内嵌双引号）返回 null，由调用方降级提示。
 * @param {string} rel - 工作区相对路径（绝对路径亦按字面保留）
 * @returns {string|null}
 */
export function formatFolderMention(rel) {
  let path = String(rel ?? "").replace(/\\/g, "/").replace(/^\.\/+/, "").replace(/\/+$/, "");
  if (path === "" || path === ".") return null;
  if (/[\u0000-\u001f\u007f-\u009f"]/u.test(path)) return null;
  if (path.split("/").some((segment) => segment === "..")) return null;
  const withSlash = `${path}/`;
  return /\s/u.test(withSlash) ? `@"${withSlash}"` : `@${withSlash}`;
}
