/**
 * model-preview-chat.jsx — 会话内 3D 模型快捷入口（two-model-preview-in-chat）。
 *
 * 两处纯增量注入：
 *  1. `conversation.chat.turnTail`（list · session）：本轮模型条——每行「模型图标 +
 *     文件名 + 3D 预览」，超出 8 个折叠为「+N」；无模型文件时返回 null（零注入）。
 *  2. `deliverables.file.actions`（list · session）：官方交付卡片动作区的「3D 预览」
 *     按钮，仅对模型文件出现（路径经 presented 事件坐标 + Chat 快照反查）。
 *
 * 两处共用深链工具 `openModelPreviewAddress`（fileAddressFor +
 * sidebarRight.openResource，见 model-preview-chat.mjs）；face 缺失或调用抛错时
 * 回退复制文件路径 + 轻量 toast（与 chip 条同一降级纪律）。
 *
 * 数据契约与推导规则全部在 model-preview-chat.mjs（node 可测）；本文件只做渲染
 * 与手势。
 */
import { copyText } from "./api.mjs";
import { ctxRef } from "./input-facade.mjs";
import { isModelExtension, modelExtensionOf } from "./model-preview-shared.mjs";
import {
  MODEL_TAIL_LIMIT,
  closingTextOf,
  collectTurnModelFiles,
  openModelPreviewAddress,
  presentedCoordinates,
  presentedPathAt
} from "./model-preview-chat.mjs";
import { uiBus } from "./ui-bus.jsx";

/** 常量选择器：宿主旧版未提供 useChat/useSessions 时退化为它（hooks 顺序不变）。 */
const noSelector = () => null;

/** locale 绑定守卫：槽位 locale 未就绪时原样返回键。 */
function localeOf(t) {
  return (key, params) => (typeof t === "function" ? t(key, params) : key);
}

/** 深链打开 3D 预览；失败回退复制绝对路径并提示。 */
async function openPreview(sessionId, cwd, path, tr) {
  const result = openModelPreviewAddress(ctxRef.current?.sidebarRight, sessionId, cwd, path);
  if (result.ok) return;
  const copied = await copyText(path);
  uiBus.toast(copied ? tr("mp.previewFallback") : tr("ex.toastFail"), copied ? "ok" : "err");
}

/** 模型图标（线框立方体；currentColor 随深浅色令牌）。 */
function ModelGlyph({ className }) {
  return (
    <span className={className} aria-hidden="true">
      <svg viewBox="0 0 16 16" fill="none">
        <path d="M8 1.9 13.4 4.8v6.4L8 14.1 2.6 11.2V4.8Z" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
        <path d="M2.8 4.9 8 7.7l5.2-2.8M8 7.7v6.2" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
      </svg>
    </span>
  );
}

/* ------------------------------------------------------------------ *
 * Turn 尾部模型条（conversation.chat.turnTail）
 * ------------------------------------------------------------------ */

export function ModelPreviewTurnTail({ turn, sessionId, t, useSessions, useChat }) {
  const tr = localeOf(t);
  const selectSessions = typeof useSessions === "function" ? useSessions : noSelector;
  const cwd = selectSessions((state) => (sessionId === undefined ? undefined : state?.byId?.[sessionId]?.cwd));
  const selectChat = typeof useChat === "function" ? useChat : noSelector;
  const turnNumber = Number.isSafeInteger(turn?.turn) ? turn.turn : undefined;
  const closingText = selectChat((snapshot) => closingTextOf(snapshot, turnNumber));

  let deliverables;
  try {
    deliverables = typeof turn?.data?.get === "function" ? turn.data.get("deliverables") : undefined;
  } catch {
    deliverables = undefined;
  }

  /* 只在 Turn 完成后出现（与官方交付卡片同一时点）；运行中的 Turn 不提前爆料。 */
  if (turn?.status === "open") return null;

  const collected = collectTurnModelFiles({ deliverables, closingText, cwd, limit: MODEL_TAIL_LIMIT });
  if (collected.entries.length === 0) return null;

  return (
    <div className="dve-mpTail" data-dve-model-tail="">
      <div className="dve-mpTailHead">
        <ModelGlyph className="dve-mpTailGlyph" />
        <span className="dve-mpTailTitle">{tr("mp.tailTitle", { count: collected.total })}</span>
      </div>
      <ul className="dve-mpTailList">
        {collected.entries.map((entry) => (
          <li key={entry.path} className="dve-mpTailRow">
            <ModelGlyph className="dve-mpTailGlyph" />
            <span className="dve-mpTailName" title={entry.path}>
              {entry.name}
            </span>
            <button
              type="button"
              className="dve-mpTailBtn"
              title={tr("mp.previewTitle", { name: entry.name })}
              aria-label={tr("mp.previewTitle", { name: entry.name })}
              onClick={() => {
                void openPreview(sessionId, cwd, entry.path, tr);
              }}
            >
              {tr("mp.preview")}
            </button>
          </li>
        ))}
      </ul>
      {collected.hidden > 0 ? <div className="dve-mpTailMore">{tr("mp.tailMore", { count: collected.hidden })}</div> : null}
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * 交付卡片「3D 预览」动作（deliverables.file.actions）
 * ------------------------------------------------------------------ */

export function ModelPreviewFileAction({ actionUrl, sessionId, t, useSessions, useChat }) {
  const tr = localeOf(t);
  const coordinates = presentedCoordinates(actionUrl);
  const seq = coordinates === null ? -1 : coordinates.seq;
  const index = coordinates === null ? -1 : coordinates.index;
  const selectChat = typeof useChat === "function" ? useChat : noSelector;
  const path = selectChat((snapshot) => (seq < 0 || index < 0 ? null : presentedPathAt(snapshot, seq, index)));
  const selectSessions = typeof useSessions === "function" ? useSessions : noSelector;
  const cwd = selectSessions((state) => (sessionId === undefined ? undefined : state?.byId?.[sessionId]?.cwd));

  if (path === null || !isModelExtension(modelExtensionOf(path))) return null;

  return (
    <button
      type="button"
      className="dve-mpAction"
      title={tr("mp.previewTitle", { name: path })}
      aria-label={tr("mp.previewTitle", { name: path })}
      onClick={() => {
        void openPreview(sessionId, cwd, path, tr);
      }}
    >
      <ModelGlyph className="dve-mpActionGlyph" />
      <span>{tr("mp.preview")}</span>
    </button>
  );
}
