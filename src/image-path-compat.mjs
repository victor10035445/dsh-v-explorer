/**
 * image-path-compat.mjs — 会话图片「斜杠+盘符」媒体 URL 的纯逻辑（无 React / 无 DOM）。
 *
 * Windows 上模型可能按 Unix 示例写出 `/C:/dir/a.png`，官方客户端原样放行并生成
 * `api/file?path=%2FC%3A%2F...`，宿主 Windows fs 解析成 `C:\C:\...` 后 404。
 * 本模块只识别并归一化这一种形态：`/api/file` 路由 + `path` 参数存在 + 解码后
 * 以 `/X:/` 或 `/X:\` 开头（X 为 ASCII 盘符）。改写只去掉盘符前的那个斜杠并
 * 重新编码，其余查询参数（含渲染器追加的 `load`）按原始字节保留，`v` 参数丢弃
 * （宿主会以 302 补当前版本号）。
 *
 * 其余形态一律零命中：远端图、`data:`/`blob:`、正常盘符路径、相对路径、POSIX
 * 绝对路径、UNC 路径、无 `path` 参数或空/非法输入。
 */

const API_FILE_ROUTE_SUFFIX = "/api/file";
const SLASH_DRIVE_PATH = /^\/[A-Za-z]:[/\\]/u;

/**
 * URL 路径是否为官方媒体路由。官方 `fileMediaUrl` 支持 http(s) 与 `dsh-app://app/`
 * 两种应用基址（返回绝对 URL），这里同时兼容相对/根相对形态；协议相对外部地址除外。
 */
function isApiFileBase(base) {
  if (typeof base !== "string" || base === "" || base.startsWith("//") || base.includes("\\")) return false;
  let parsed;
  try {
    parsed = new URL(base, "http://dsh.invalid");
  } catch {
    return false;
  }
  const supportedProtocol =
    parsed.protocol === "http:" ||
    parsed.protocol === "https:" ||
    (parsed.protocol === "dsh-app:" && parsed.host === "app");
  if (!supportedProtocol) return false;
  return parsed.pathname.endsWith(API_FILE_ROUTE_SUFFIX);
}

/** 按查询串规则解码一个参数名/值；非法百分号转义返回 null，不抛错。 */
function decodeQueryComponent(value) {
  try {
    return decodeURIComponent(value.replace(/\+/gu, " "));
  } catch {
    return null;
  }
}

/**
 * 解析目标媒体 URL 的原始片段。为了做到「除 path/v 外原样保留」，这里不重新
 * 序列化整个 URL，而是按 `?` / `#` / `&` 切开后只替换 path 那一段。
 */
function inspectSlashDriveMediaUrl(url) {
  if (typeof url !== "string" || url === "") return null;
  const hashAt = url.indexOf("#");
  const hash = hashAt < 0 ? "" : url.slice(hashAt);
  const beforeHash = hashAt < 0 ? url : url.slice(0, hashAt);
  const queryAt = beforeHash.indexOf("?");
  if (queryAt < 0) return null;
  const base = beforeHash.slice(0, queryAt);
  if (!isApiFileBase(base)) return null;

  const query = beforeHash.slice(queryAt + 1);
  if (query === "") return null;
  const parts = query.split("&");
  const parsed = [];
  let pathIndex = -1;
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];
    const equalsAt = part.indexOf("=");
    const rawKey = equalsAt < 0 ? part : part.slice(0, equalsAt);
    const rawValue = equalsAt < 0 ? "" : part.slice(equalsAt + 1);
    const key = decodeQueryComponent(rawKey);
    if (key === null) return null;
    if (key === "path" && pathIndex < 0) pathIndex = index;
    parsed.push({ key, rawValue });
  }
  if (pathIndex < 0) return null;
  const decodedPath = decodeQueryComponent(parsed[pathIndex].rawValue);
  if (decodedPath === null || !SLASH_DRIVE_PATH.test(decodedPath)) return null;
  return { base, hash, parts, parsed, pathIndex, decodedPath };
}

/**
 * 判断媒体 URL 是否命中「斜杠+盘符」兼容目标。
 * @param {unknown} url 媒体 URL 字符串。
 * @returns {boolean} 命中为 true；空/非法/非目标输入为 false。
 */
export function isSlashDriveMediaUrl(url) {
  return inspectSlashDriveMediaUrl(url) !== null;
}

/**
 * 归一化「斜杠+盘符」媒体 URL。
 * @param {unknown} url 媒体 URL 字符串。
 * @returns {string|null} 改写后的 URL；非目标、空或非法输入返回 null（调用方零写入）。
 */
export function normalizeSlashDriveMediaUrl(url) {
  const inspected = inspectSlashDriveMediaUrl(url);
  if (inspected === null) return null;
  const { base, hash, parts, parsed, pathIndex, decodedPath } = inspected;
  const normalizedPath = decodedPath.slice(1);
  const kept = [];
  for (let index = 0; index < parts.length; index += 1) {
    if (index === pathIndex) {
      kept.push(`path=${encodeURIComponent(normalizedPath)}`);
    } else if (parsed[index].key !== "v") {
      kept.push(parts[index]);
    }
  }
  return `${base}?${kept.join("&")}${hash}`;
}
