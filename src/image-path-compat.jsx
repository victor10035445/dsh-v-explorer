/**
 * image-path-compat.jsx — 会话图片路径兼容的 DOM 注入面（markdown-image-win-path-compat）。
 *
 * 官方 `MarkdownImage` 在加载失败后会把 `<img>` 替换为 alt 文本退化节点，原始 URL
 * 随之丢失，因此只能在节点仍在 DOM 中时改写。这里用 document 级 MutationObserver
 * 监视挂载/属性变化，经 requestAnimationFrame 每帧合并扫描一次；命中目标的 `<img>`
 * 立即写入归一化后的 `src` 并打 data 标记，已标记节点不再重复赋值。
 *
 * 不依赖类名、层级或宿主 API；任务页/会话切换、分栏变化均不影响。官方未来原生
 * 修复后纯逻辑匹配零命中，本层自然空转。安装返回断开清理入口（disconnect observer
 * + 取消待执行帧 + 摘除本层写入的节点标记），由 client 的 ctx.effect 托管。
 */
import { normalizeSlashDriveMediaUrl } from "./image-path-compat.mjs";

/** 已改写节点标记；幂等识别与卸载清理共用。 */
export const IMAGE_PATH_COMPAT_MARKER = "data-dve-image-path-fixed";

/** 目标节点候选；兼容带前导斜杠与相对形态，最终仍由纯逻辑三重合取判定。 */
const IMAGE_SELECTOR = 'img[src*="/api/file"], img[src*="api/file"]';

/** 只需观察插入与 src 变化；节点自身的 data 标记变更不触发扫描。 */
const OBSERVER_OPTIONS = {
  childList: true,
  subtree: true,
  attributes: true,
  attributeFilter: ["src"]
};

/** 没有可观察文档/观察器能力时整体不注册（返回安全 no-op）。 */
function noop() {}

/**
 * 安装会话图片路径兼容观察器。
 * @param {{
 *   document?: Document,
 *   MutationObserver?: typeof MutationObserver,
 *   requestAnimationFrame?: (callback: FrameRequestCallback) => number,
 *   cancelAnimationFrame?: (handle: number) => void
 * }=} options 测试可注入依赖；默认取当前 document 与全局观察器。
 * @returns {() => void} 断开清理入口；幂等可重复调用。
 */
export function installImagePathCompat(options = {}) {
  const doc = options.document ?? (typeof document !== "undefined" ? document : undefined);
  const Observer = options.MutationObserver ?? globalThis.MutationObserver;
  if (!doc || typeof doc.querySelectorAll !== "function" || typeof Observer !== "function") return noop;

  const injectedRaf = typeof options.requestAnimationFrame === "function" ? options.requestAnimationFrame : null;
  const globalRaf = typeof globalThis.requestAnimationFrame === "function" ? globalThis.requestAnimationFrame.bind(globalThis) : null;
  const usingGlobalRaf = injectedRaf === null && globalRaf !== null;
  const requestFrame =
    injectedRaf ??
    globalRaf ??
    ((callback) => setTimeout(() => callback(Date.now()), 16));
  const injectedCancel = typeof options.cancelAnimationFrame === "function" ? options.cancelAnimationFrame : null;
  const globalCancel = typeof globalThis.cancelAnimationFrame === "function" ? globalThis.cancelAnimationFrame.bind(globalThis) : null;
  const cancelFrame =
    injectedCancel ??
    (usingGlobalRaf && globalCancel !== null
      ? globalCancel
      : (handle) => clearTimeout(handle));

  let stopped = false;
  let frameHandle = null;
  const marked = new Set();

  const fixImage = (image) => {
    if (!image || typeof image.getAttribute !== "function") return;
    if (image.hasAttribute?.(IMAGE_PATH_COMPAT_MARKER) || image.getAttribute(IMAGE_PATH_COMPAT_MARKER) !== null) return;
    const current = image.getAttribute("src");
    const normalized = normalizeSlashDriveMediaUrl(current);
    if (normalized === null || normalized === current) return;
    try {
      image.setAttribute("src", normalized);
      image.setAttribute(IMAGE_PATH_COMPAT_MARKER, "");
      marked.add(image);
    } catch {
      /* 单个节点异常不影响其余图片扫描 */
    }
  };

  const scan = () => {
    if (stopped) return;
    for (const image of doc.querySelectorAll(IMAGE_SELECTOR)) fixImage(image);
  };

  const schedule = () => {
    if (stopped || frameHandle !== null) return;
    frameHandle = requestFrame(() => {
      frameHandle = null;
      scan();
    });
  };

  let observer;
  try {
    observer = new Observer(() => schedule());
    scan();
    observer.observe(doc, OBSERVER_OPTIONS);
  } catch {
    try {
      observer?.disconnect?.();
    } catch {
      /* ignore */
    }
    return noop;
  }

  const disconnect = () => {
    if (stopped) return;
    stopped = true;
    try {
      observer.disconnect();
    } catch {
      /* ignore */
    }
    if (frameHandle !== null) {
      try {
        cancelFrame(frameHandle);
      } catch {
        /* ignore */
      }
      frameHandle = null;
    }
    for (const image of marked) {
      try {
        image.removeAttribute?.(IMAGE_PATH_COMPAT_MARKER);
      } catch {
        /* 节点已不可写：标记随节点生命周期自然消失 */
      }
    }
    marked.clear();
  };
  return disconnect;
}
