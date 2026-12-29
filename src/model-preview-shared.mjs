/**
 * model-preview-shared.mjs — 3D 模型预览渲染器的元数据与纯逻辑（无 JSX、无
 * three、无 DOM，node 可直接测）。
 *
 * 字节通道（design D2 实施修订）：`ctx.remote.workspaceFiles`（官方生成 Remote）
 * 的 `stat` + **分窗 `readBytes`**，而不是 `/api/file?path=`：
 *  - `/api/file` 只接受绝对路径，且宿主侧上限是 `attachments.imageLimits.maxImageBytes`
 *    （默认 20MB，dsh-api-session-controller media-references.js），大模型必然 413；
 *  - `workspaceFiles.readBytes` 支持 `{range}` 分窗（宿主默认 2MiB/窗，可在
 *    `workspace-file/too-large.details.limit` 里读到真实上限后自适应），也支持
 *    `{baseFile}` 相对路径读取——官方 html 渲染器的 read-relative 走的就是它。
 *  - `stat` 提供文件大小（上限预检）与 version（`loaded(version)` 上报，喂官方
 *    revision / 自动刷新语义）。
 *
 * 上限决策与路径安全规则都是纯函数，测试见 tests/model-preview-smoke.mjs。
 */
import { sessionFileAddress, workspaceLocation } from "./workspace-path.mjs";

/* ------------------------------------------------------------------ *
 * 常量（单一来源：two 提案复用同一组扩展名）
 * ------------------------------------------------------------------ */

/** 渲染器 id（documentPreviews 注册名 = 文档子槽 key）。 */
export const MODEL_PREVIEW_ID = "dsh-v-explorer/model3d";

/** 首版支持的模型后缀（无前导点，小写）。 */
export const MODEL_EXTENSIONS = ["glb", "gltf", "obj", "stl", "ply"];

/** 其中字节不是可读文本的后缀：声明后失去纯文本回退（官方 registry 语义）。 */
export const MODEL_BINARY_EXTENSIONS = ["glb", "stl", "ply"];

/** 默认单文件大小上限：200MB（three 场景内存约数倍于文件体积，上限是硬保护）。 */
export const DEFAULT_MODEL_SIZE_LIMIT = 200 * 1024 * 1024;

/** 上限可调区间与预设（超限错误条里一键提高）。 */
export const MODEL_SIZE_LIMIT_MIN = 1 * 1024 * 1024;
export const MODEL_SIZE_LIMIT_MAX = 8 * 1024 * 1024 * 1024;
export const MODEL_SIZE_LIMIT_PRESETS = [200 * 1024 * 1024, 500 * 1024 * 1024, 1024 * 1024 * 1024];

/** 上限偏好的 localStorage 键（渲染器自管偏好，宿主无插件设置面）。 */
export const MODEL_SIZE_LIMIT_STORAGE_KEY = "dsh-v-explorer:model-size-limit";

/** 单次分窗读取字节数：对齐宿主 workspace-files 的 `maxBytes` 默认值（2MiB）。 */
export const MODEL_CHUNK_BYTES = 2 * 1024 * 1024;

/** 视图默认态：线框关、网格地面开、自动环绕开（慢速环绕是预览页的默认动效）。 */
export const MODEL_VIEW_DEFAULTS = Object.freeze({ wireframe: false, grid: true, orbit: true });

/**
 * 自动环绕周期（秒/圈）：OrbitControls 时间基 update(delta) 下
 * autoRotateSpeed = 60 / period（speed 1 ↔ 60 秒一圈），与刷新率无关。
 */
export const MODEL_ORBIT_PERIOD_SECONDS = 60;

/**
 * 自动环绕使用的时间基 delta（秒）：未开启环绕返回 null（走 OrbitControls 默认帧基）；
 * 开启时单帧夹到 0.1s，避免标签页唤醒/掉帧后相机跳转。
 * @param {boolean} autoRotate 是否开启自动环绕。
 * @param {number} delta 距上一帧的秒数。
 * @returns {number|null} 传给 controls.update 的 delta。
 */
export function orbitDeltaSeconds(autoRotate, delta) {
  if (autoRotate !== true) return null;
  const value = Number(delta);
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.min(value, 0.1);
}

/** 1x1 中性灰 PNG（缺失贴图的占位：材质降级为灰模，几何仍完整可见）。 */
export const MISSING_TEXTURE_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGOYNm3afwAGSgLCLKdvUwAAAABJRU5ErkJggg==";

/** 渲染器定义元数据（官方契约：title 是 () => string，工具栏渲染时求值）。 */
export function modelPreviewDefinition(title) {
  return {
    id: MODEL_PREVIEW_ID,
    extensions: [...MODEL_EXTENSIONS],
    binaryExtensions: [...MODEL_BINARY_EXTENSIONS],
    priority: "extension",
    title,
    loading: "renderer",
    wrap: false
  };
}

/* ------------------------------------------------------------------ *
 * 错误
 * ------------------------------------------------------------------ */

/**
 * 模型加载/解析失败的统一错误：`kind` 决定 UI 文案分支。
 * kind ∈ size | draco | compressed | parse | read | address | remote | empty | webgl
 */
export class ModelLoadError extends Error {
  constructor(kind, message, extra = {}) {
    super(message);
    this.name = "ModelLoadError";
    this.kind = kind;
    Object.assign(this, extra);
  }
}

/** AbortError 判定（fetch / Remote 取消的两种常见形态）。 */
export function isAbortError(error) {
  return error?.name === "AbortError" || error?.code === "ABORT_ERR";
}

/** RemoteFailure → ModelLoadError（保留 code 与 message，方便错误条展示）。 */
export function remoteFailureError(failure) {
  const code = typeof failure?.code === "string" ? failure.code : "gateway/internal";
  const message = typeof failure?.message === "string" && failure.message !== "" ? failure.message : code;
  return new ModelLoadError("read", message, { code, details: failure?.details });
}

/* ------------------------------------------------------------------ *
 * 路径与扩展名
 * ------------------------------------------------------------------ */

/** 后缀（小写、无点）；没有后缀返回空串。 */
export function modelExtensionOf(path) {
  const text = String(path ?? "");
  const name = text.slice(Math.max(text.lastIndexOf("/"), text.lastIndexOf("\\")) + 1);
  const cut = name.lastIndexOf(".");
  if (cut < 0 || cut === name.length - 1) return "";
  return name.slice(cut + 1).toLowerCase();
}

/** 是否本渲染器支持的模型后缀。 */
export function isModelExtension(extension) {
  return MODEL_EXTENSIONS.includes(String(extension ?? "").toLowerCase());
}

/** 后缀 → 解析族：glb 与 gltf 同走 GLTFLoader。 */
export function modelFormatOf(extension) {
  const ext = String(extension ?? "").toLowerCase();
  if (ext === "glb" || ext === "gltf") return "gltf";
  if (ext === "obj" || ext === "stl" || ext === "ply") return ext;
  return "";
}

/**
 * 解析 `dsh-resource://file/session/<sessionId>/<path>` 地址（逐段解码；query /
 * fragment 忽略）。非 session scope、缺会话或解码失败返回 undefined。
 */
export function parseSessionFileAddress(address) {
  const prefix = "dsh-resource://file/";
  if (typeof address !== "string" || !address.startsWith(prefix)) return undefined;
  const end = address.search(/[?#]/);
  const body = address.slice(prefix.length, end === -1 ? undefined : end);
  const parts = body.split("/");
  if (parts[0] !== "session") return undefined;
  const id = parts[1];
  if (id === undefined || id === "") return undefined;
  const segments = parts.slice(2);
  if (segments.length === 0) return undefined;
  try {
    return {
      sessionId: decodeURIComponent(id),
      path: segments.map((segment) => decodeURIComponent(segment)).join("/")
    };
  } catch {
    return undefined;
  }
}

/**
 * `.gltf` 外部依赖引用的安全解析（对齐官方 html read-relative 规则）：
 * 剥 query/fragment → decodeURIComponent → 拒绝空串、带 scheme（含 `data:`，
 * 由调用方先行直通）、以 `/` 或 `\` 开头的绝对路径、反斜杠、NUL。
 *
 * @returns {{ok: true, path: string} | {ok: false, reason: string}}
 */
export function gltfDependencyPath(reference) {
  if (typeof reference !== "string" || reference === "") return { ok: false, reason: "empty" };
  const suffix = reference.search(/[?#]/);
  let path = suffix === -1 ? reference : reference.slice(0, suffix);
  try {
    path = decodeURIComponent(path);
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (path === "") return { ok: false, reason: "empty" };
  if (/^(?:[a-z][a-z\d+.-]*:|[/\\])/iu.test(path)) return { ok: false, reason: "absolute" };
  if (path.includes("\0")) return { ok: false, reason: "nul" };
  if (path.includes("\\")) return { ok: false, reason: "backslash" };
  return { ok: true, path };
}

/** 依赖地址：由根文件所在会话 + Host 返回的绝对路径构造（官方同款）。 */
export function dependencyAddress(sessionId, absolutePath) {
  return sessionFileAddress(sessionId, absolutePath);
}

/* ------------------------------------------------------------------ *
 * 大小上限与偏好
 * ------------------------------------------------------------------ */

/** 人类可读字节数（错误条/进度共用）。 */
export function formatBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value < 0) return "?";
  if (value >= 1024 * 1024 * 1024) return `${(value / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  if (value >= 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(value % (1024 * 1024) === 0 ? 0 : 1)} MB`;
  if (value >= 1024) return `${Math.round(value / 1024)} KB`;
  return `${Math.round(value)} B`;
}

/** 把任意输入夹到上限可调区间；非数字回退默认值。 */
export function clampSizeLimit(limit) {
  const value = Number(limit);
  if (!Number.isFinite(value) || value <= 0) return DEFAULT_MODEL_SIZE_LIMIT;
  return Math.min(MODEL_SIZE_LIMIT_MAX, Math.max(MODEL_SIZE_LIMIT_MIN, Math.round(value)));
}

/** localStorage 原始字符串 → 合法上限或 null（损坏/越界视为未设置）。 */
export function parseStoredSizeLimit(raw) {
  if (typeof raw !== "string" || raw.trim() === "") return null;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return null;
  if (value < MODEL_SIZE_LIMIT_MIN || value > MODEL_SIZE_LIMIT_MAX) return null;
  return Math.round(value);
}

/**
 * 上限决策：文件大小未知时放行（进度条转不确定态），已知且超限即拒绝。
 * @returns {{ok: boolean, bytes: number|undefined, limit: number, reason?: 'too-large'}}
 */
export function sizeDecision(bytes, limit) {
  const cap = clampSizeLimit(limit);
  const total = Number.isFinite(bytes) && bytes >= 0 ? bytes : undefined;
  if (total !== undefined && total > cap) return { ok: false, reason: "too-large", bytes: total, limit: cap };
  return { ok: true, bytes: total, limit: cap };
}

/** 进度百分比（0..100 整数）；总量未知返回 null（UI 走不确定态）。 */
export function progressPercent(received, total) {
  if (!Number.isFinite(total) || total <= 0) return null;
  if (!Number.isFinite(received) || received <= 0) return 0;
  return Math.max(0, Math.min(100, Math.floor((received / total) * 100)));
}

/* ------------------------------------------------------------------ *
 * 分窗读取
 * ------------------------------------------------------------------ */

/** 已收到字节的分窗累计（纯函数便于测试）：按 offset 追加，返回整块 Uint8Array。 */
export function concatChunks(chunks, totalBytes) {
  const length = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const size = Number.isFinite(totalBytes) && totalBytes >= 0 ? Math.max(length, totalBytes) : length;
  const out = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
}

/**
 * 经 workspaceFiles 分窗读取整个文件（进度、取消、上限校验都在这里）。
 *
 * @param {object} options
 * @param {{stat: Function, readBytes: Function}} options.remote workspaceFiles Remote
 * @param {string} options.sessionId 根文件所在会话
 * @param {string} options.path 根文件绝对路径（主文件 RPC 不带 baseFile 例外）
 * @param {number} options.limit 字节上限
 * @param {AbortSignal=} options.signal 取消信号（tab 关闭 / 新 revision）
 * @param {number=} options.chunkBytes 单窗字节数（默认 MODEL_CHUNK_BYTES，可被宿主上限下调）
 * @param {(progress: {received: number, total?: number}) => void=} options.onProgress
 * @param {() => Promise<any>=} options.statFile 可替换的 stat（测试用）
 * @returns {Promise<{data: Uint8Array, version?: string, bytes: number}>}
 */
export async function readModelBytes(options) {
  const {
    remote,
    sessionId,
    path,
    limit,
    signal,
    onProgress,
    chunkBytes = MODEL_CHUNK_BYTES
  } = options;
  const location = workspaceLocation(path);
  const statFile = options.statFile ?? ((id, target, abort) => remote.stat(id, target, abort));

  const throwIfAborted = () => {
    if (signal?.aborted) {
      const error = new Error("aborted");
      error.name = "AbortError";
      throw error;
    }
  };
  throwIfAborted();

  let info = null;
  try {
    const stat = await statFile(sessionId, location, signal);
    if (!stat?.ok) throw remoteFailureError(stat?.error);
    info = stat.value;
  } catch (error) {
    if (isAbortError(error) || signal?.aborted) throw error;
    throw error instanceof ModelLoadError ? error : new ModelLoadError("read", String(error?.message ?? error));
  }

  const decision = sizeDecision(info?.bytes, limit);
  if (!decision.ok) {
    throw new ModelLoadError("size", `model exceeds ${formatBytes(decision.limit)}`, {
      bytes: decision.bytes,
      limit: decision.limit
    });
  }

  const total = decision.bytes;
  onProgress?.({ received: 0, total });
  let chunk = Math.max(1, Math.round(chunkBytes));

  const chunks = [];
  let offset = 0;
  let received = 0;
  let version = typeof info?.version === "string" ? info.version : undefined;

  for (;;) {
    throwIfAborted();
    let result;
    try {
      result = await remote.readBytes(sessionId, location, { range: { offset, length: chunk } }, signal);
    } catch (error) {
      if (isAbortError(error) || signal?.aborted) throw error;
      throw new ModelLoadError("read", String(error?.message ?? error));
    }
    if (!result?.ok) {
      /* 宿主单窗上限比我们请求的小：读回真实上限，缩窗重试同一 offset。 */
      const hostLimit = Number(result?.error?.details?.limit);
      if (result?.error?.code === "workspace-file/too-large" && Number.isFinite(hostLimit) && hostLimit > 0 && hostLimit < chunk) {
        chunk = Math.max(1, Math.round(hostLimit));
        continue;
      }
      throw remoteFailureError(result?.error);
    }
    const value = result.value;
    if (typeof value?.version === "string") version = value.version;
    if (typeof value?.bytes === "number") {
      const fresh = sizeDecision(value.bytes, limit);
      if (!fresh.ok) {
        throw new ModelLoadError("size", `model exceeds ${formatBytes(fresh.limit)}`, {
          bytes: fresh.bytes,
          limit: fresh.limit
        });
      }
    }
    const data = value?.data instanceof Uint8Array ? value.data : new Uint8Array(0);
    if (data.byteLength > 0) {
      chunks.push(data);
      received += data.byteLength;
      offset += data.byteLength;
      /* 宿主没报文件大小时（少数后端），分窗累计本身就是上限校验。 */
      if (received > decision.limit) {
        throw new ModelLoadError("size", `model exceeds ${formatBytes(decision.limit)}`, {
          bytes: received,
          limit: decision.limit
        });
      }
      onProgress?.({ received, total: Number.isFinite(value?.bytes) ? value.bytes : total });
    }
    if (data.byteLength === 0 || value?.eof === true) break;
  }

  throwIfAborted();
  if (received === 0) throw new ModelLoadError("empty", "model file is empty");
  return { data: concatChunks(chunks, received), version, bytes: received };
}

/* ------------------------------------------------------------------ *
 * GLB / glTF 检查
 * ------------------------------------------------------------------ */

/**
 * 取 GLB 的 JSON chunk 文本（不解析二进制块）；不是 GLB / 截断 / 版本非 2 返回
 * undefined。用于 DRACO 等压缩扩展的前置检测。
 */
export function glbJsonChunk(buffer) {
  if (!(buffer instanceof Uint8Array) || buffer.byteLength < 20) return undefined;
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  if (view.getUint32(0, true) !== 0x46546c67) return undefined; // "glTF"
  if (view.getUint32(4, true) !== 2) return undefined;
  const chunkLength = view.getUint32(12, true);
  if (view.getUint32(16, true) !== 0x4e4f534a) return undefined; // "JSON"
  const end = Math.min(20 + chunkLength, buffer.byteLength);
  if (end <= 20) return undefined;
  const text = new TextDecoder().decode(buffer.subarray(20, end)).replace(/\u0000+$/u, "").trim();
  return text.startsWith("{") ? text : undefined;
}

/**
 * glTF JSON 里的压缩扩展检测（DRACO / meshopt / KTX2）。
 * @returns {{draco: boolean, meshopt: boolean, ktx2: boolean}}
 */
export function gltfCompressionOf(jsonText) {
  const empty = { draco: false, meshopt: false, ktx2: false };
  let json;
  try {
    json = JSON.parse(String(jsonText ?? ""));
  } catch {
    return empty;
  }
  if (json === null || typeof json !== "object") return empty;
  const names = new Set([
    ...(Array.isArray(json.extensionsRequired) ? json.extensionsRequired : []),
    ...(Array.isArray(json.extensionsUsed) ? json.extensionsUsed : [])
  ]);
  return {
    draco: names.has("KHR_draco_mesh_compression"),
    meshopt: names.has("EXT_meshopt_compression"),
    ktx2: names.has("KHR_texture_basisu")
  };
}

/** 压缩扩展 → 错误（DRACO 单独文案，其余给扩展名）。 */
export function compressionError(compression) {
  if (compression?.draco) {
    return new ModelLoadError("draco", "model uses KHR_draco_mesh_compression");
  }
  const extension = compression?.meshopt ? "EXT_meshopt_compression" : compression?.ktx2 ? "KHR_texture_basisu" : "";
  if (extension !== "") return new ModelLoadError("compressed", `model uses ${extension}`, { extension });
  return null;
}

/** 是否内联 `data:` URI（内联缓冲/贴图由 GLTFLoader 自行解码，不声明依赖）。 */
export function isDataUri(uri) {
  return typeof uri === "string" && /^data:/iu.test(uri);
}

/**
 * glTF 外部依赖清单（buffers[].uri 与 images[].uri 的非 data: 引用，去重保序）。
 * @returns {Array<{kind: 'buffer'|'image', index: number, uri: string}>}
 */
export function gltfExternalReferences(json) {
  const out = [];
  if (json === null || typeof json !== "object") return out;
  const push = (kind, list) => {
    if (!Array.isArray(list)) return;
    list.forEach((entry, index) => {
      const uri = entry?.uri;
      if (typeof uri !== "string" || uri === "" || isDataUri(uri)) return;
      out.push({ kind, index, uri });
    });
  };
  push("buffer", json.buffers);
  push("image", json.images);
  return out;
}
