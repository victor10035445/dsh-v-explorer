/**
 * 会话图片路径兼容纯逻辑冒烟（markdown-image-win-path-compat；无 DOM / 无 React）：
 *  1. cube 会话实测形态（含宿主追加的 load）命中并归一化
 *  2. 带 v 的防御性形态：v 丢弃、其余参数原样保留、path 重新编码
 *  3. 排除形态：远端协议图、正常盘符、相对/POSIX/UNC、无 path、空/非法输入
 *  4. 幂等：归一化结果再次判定不命中、归一化返回 null
 * 运行：node tests/image-path-compat-smoke.mjs
 */
import { isSlashDriveMediaUrl, normalizeSlashDriveMediaUrl } from "../src/image-path-compat.mjs";

const assert = (cond, message) => {
  if (!cond) throw new Error("FAIL: " + message);
};
const eq = (actual, expected, message) =>
  assert(actual === expected, message + `（actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}）`);

/* ---- 1. cube 会话实测形态（宿主实际追加 load） ---- */
{
  const url = "api/file?path=%2FC%3A%2Fproject%2Fcube%2Ftests%2Foutput%2Ftitle.jpg&load=42";
  eq(isSlashDriveMediaUrl(url), true, "cube 实测形态命中");
  eq(
    normalizeSlashDriveMediaUrl(url),
    "api/file?path=C%3A%2Fproject%2Fcube%2Ftests%2Foutput%2Ftitle.jpg&load=42",
    "去前导斜杠并保留 load"
  );
  eq(
    normalizeSlashDriveMediaUrl("/api/file?path=%2FC%3A%2Fproject%2Fcube%2Ftests%2Foutput%2Ftitle.jpg&load=7"),
    "/api/file?path=C%3A%2Fproject%2Fcube%2Ftests%2Foutput%2Ftitle.jpg&load=7",
    "根相对 URL 保持根相对形态"
  );
  eq(
    normalizeSlashDriveMediaUrl("http://127.0.0.1:7520/api/file?path=%2FC%3A%2Fproject%2Fcube%2Ftests%2Foutput%2Ftitle.jpg&load=1"),
    "http://127.0.0.1:7520/api/file?path=C%3A%2Fproject%2Fcube%2Ftests%2Foutput%2Ftitle.jpg&load=1",
    "官方 fileMediaUrl 的 http 绝对 URL 保持前缀与参数"
  );
  eq(
    normalizeSlashDriveMediaUrl("dsh-app://app/api/file?path=%2FC%3A%2Fproject%2Fcube%2Ftests%2Foutput%2Ftitle.jpg&load=1"),
    "dsh-app://app/api/file?path=C%3A%2Fproject%2Fcube%2Ftests%2Foutput%2Ftitle.jpg&load=1",
    "官方 fileMediaUrl 的 dsh-app 绝对 URL 保持前缀与参数"
  );
}

/* ---- 2. 带 v 的防御性形态：丢弃 v，其余参数原样保留 ---- */
{
  const url =
    "api/file?path=%2FC%3A%2Frepo%2Fa.png&v=abc123&load=42&cache=keep%2Fraw&empty=&x=a+b#preview";
  eq(isSlashDriveMediaUrl(url), true, "带附加参数的命中形态");
  eq(
    normalizeSlashDriveMediaUrl(url),
    "api/file?path=C%3A%2Frepo%2Fa.png&load=42&cache=keep%2Fraw&empty=&x=a+b#preview",
    "仅替换 path、删除 v，其余参数与片段原样保留"
  );
  eq(
    normalizeSlashDriveMediaUrl("api/file?path=%2FC%3A%5Crepo%5Ca.png&load=3"),
    "api/file?path=C%3A%5Crepo%5Ca.png&load=3",
    "反斜杠盘符路径去前导斜杠后重编码"
  );
  eq(
    normalizeSlashDriveMediaUrl("api/file?path=/d:/work/a.png&v=1"),
    "api/file?path=d%3A%2Fwork%2Fa.png",
    "path 可未编码或编码、盘符大小写保留；只剩 path 时不留尾随 &"
  );
}

/* ---- 3. 排除形态：零命中、零改写 ---- */
{
  const excluded = [
    ["https://example.com/a.png", "HTTPS 远端图"],
    ["http://example.com/a.png?path=%2FC%3A%2Fa.png", "无 api/file 路由的 HTTP URL"],
    ["data:image/png;base64,iVBORw0KGgo=", "data URL"],
    ["blob:http://127.0.0.1:7520/1234", "blob URL"],
    ["api/file?path=C%3A%2Fproject%2Fcube%2Fa.jpg&load=1", "正常盘符路径"],
    ["api/file?path=%2Fhome%2Fuser%2Fa.jpg&load=1", "POSIX 绝对路径"],
    ["api/file?path=%2F%2Fserver%2Fshare%2Fa.jpg", "UNC 斜杠路径"],
    ["api/file?path=%5C%5Cserver%5Cshare%5Ca.jpg", "UNC 反斜杠路径"],
    ["api/file?path=relative%2Fa.jpg", "相对路径"],
    ["api/file?load=1", "无 path 参数"],
    ["api/file?", "空查询串"],
    ["api/not-file?path=%2FC%3A%2Fa.png", "非 api/file 路由"],
    ["/C:/project/cube/a.jpg", "只有杂交路径、不是媒体 URL"],
    ["api/file?path=%E0%A4%A", "非法百分号转义"],
    ["", "空串"],
    [null, "null"],
    [undefined, "undefined"],
    [new URL("https://example.com/a.png"), "非字符串 URL 对象"],
  ];
  for (const [url, label] of excluded) {
    eq(isSlashDriveMediaUrl(url), false, `排除：${label}`);
    eq(normalizeSlashDriveMediaUrl(url), null, `排除：${label} → null`);
  }
  eq(isSlashDriveMediaUrl("//example.com/api/file?path=%2FC%3A%2Fa.png"), false, "协议相对外部地址不当作同源媒体路由");
  eq(normalizeSlashDriveMediaUrl("//example.com/api/file?path=%2FC%3A%2Fa.png"), null, "协议相对外部地址不改写");
}

/* ---- 4. 幂等：已是盘符形态返回 null，再归一化仍不变 ---- */
{
  const normalized = normalizeSlashDriveMediaUrl("api/file?path=%2FC%3A%2Frepo%2Fa.png&load=9");
  eq(normalized, "api/file?path=C%3A%2Frepo%2Fa.png&load=9", "首次归一化结果");
  eq(isSlashDriveMediaUrl(normalized), false, "归一化结果不再命中");
  eq(normalizeSlashDriveMediaUrl(normalized), null, "再次归一化返回 null（幂等零写入）");
}

console.log("\nALL IMAGE-PATH-COMPAT SMOKE TESTS PASSED");
