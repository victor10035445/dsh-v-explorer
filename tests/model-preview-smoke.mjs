/**
 * 3D 模型预览纯逻辑冒烟测试（无 DOM / 无 three；three 只在构建与真机验收覆盖）：
 *  1. 渲染器元数据：扩展名集合、二进制子集、definition 形状
 *  2. 后缀识别与 glb/gltf 归族
 *  3. session 文件地址解析（含编码、query/fragment、非 session scope）
 *  4. .gltf 外部依赖路径安全规则（对齐官方 html read-relative）
 *  5. 大小上限决策 / 偏好解析 / 字节格式 / 进度百分比
 *  6. readModelBytes：分窗累计、进度、宿主单窗上限自适应、超限拒绝、取消、空文件、Remote 失败
 *  7. GLB JSON chunk 与压缩扩展（DRACO/meshopt/KTX2）检测
 *  8. glTF 外部依赖清单（data: 直通不声明）
 *  9. 视图态总线（快照/订阅/命令/forget/相机/自动环绕开关）
 * 10. 缺失贴图占位常量可解码且为 1x1 不透明中性灰
 * 运行：node tests/model-preview-smoke.mjs
 */
import {
  DEFAULT_MODEL_SIZE_LIMIT,
  MODEL_BINARY_EXTENSIONS,
  MODEL_CHUNK_BYTES,
  MODEL_EXTENSIONS,
  MODEL_ORBIT_PERIOD_SECONDS,
  MODEL_PREVIEW_ID,
  MODEL_SIZE_LIMIT_MAX,
  MODEL_SIZE_LIMIT_MIN,
  MODEL_SIZE_LIMIT_PRESETS,
  MODEL_VIEW_DEFAULTS,
  ModelLoadError,
  MISSING_TEXTURE_DATA_URL,
  clampSizeLimit,
  compressionError,
  formatBytes,
  glbJsonChunk,
  gltfCompressionOf,
  gltfDependencyPath,
  gltfExternalReferences,
  isDataUri,
  isModelExtension,
  modelExtensionOf,
  modelFormatOf,
  modelPreviewDefinition,
  orbitDeltaSeconds,
  parseSessionFileAddress,
  parseStoredSizeLimit,
  progressPercent,
  readModelBytes,
  sizeDecision
} from "../src/model-preview-shared.mjs";
import { MODEL_VIEW_EMPTY, createModelViewBus } from "../src/model-view-bus.mjs";
import { dictionaries } from "../src/dictionaries.mjs";
import { inflateSync } from "node:zlib";

const assert = (cond, message) => {
  if (!cond) throw new Error("FAIL: " + message);
};
const eq = (actual, expected, message) =>
  assert(actual === expected, message + `（actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}）`);

/* ---- 1. 元数据 ---- */
eq(MODEL_PREVIEW_ID, "dsh-v-explorer/model3d", "渲染器 id");
eq(MODEL_EXTENSIONS.join(","), "glb,gltf,obj,stl,ply", "首版格式集合");
eq(MODEL_BINARY_EXTENSIONS.join(","), "glb,stl,ply", "二进制后缀集合");
assert(MODEL_BINARY_EXTENSIONS.every((ext) => MODEL_EXTENSIONS.includes(ext)), "binaryExtensions 必须是 extensions 子集");
eq(DEFAULT_MODEL_SIZE_LIMIT, 200 * 1024 * 1024, "默认上限 200MB");
eq(MODEL_CHUNK_BYTES, 2 * 1024 * 1024, "分窗 2MiB（对齐宿主 maxBytes 默认）");
eq(MODEL_VIEW_DEFAULTS.wireframe, false, "默认线框关");
eq(MODEL_VIEW_DEFAULTS.grid, true, "默认网格地面开");
eq(MODEL_VIEW_DEFAULTS.orbit, true, "默认自动环绕开（预览页默认动效）");
eq(MODEL_ORBIT_PERIOD_SECONDS, 60, "自动环绕周期 60 秒/圈");

const def = modelPreviewDefinition(() => "3D");
eq(def.id, MODEL_PREVIEW_ID, "definition id");
eq(def.extensions.join(","), "glb,gltf,obj,stl,ply", "definition extensions");
eq(def.binaryExtensions.join(","), "glb,stl,ply", "definition binaryExtensions");
eq(def.priority, "extension", "extension 优先级（默认胜出）");
eq(def.loading, "renderer", "loading renderer（自管加载）");
eq(def.wrap, false, "3D 不消费 wrap");
eq(def.title(), "3D", "title 为 locale 函数");

/* ---- 2. 后缀 ---- */
eq(modelExtensionOf("assets/hero.GLB"), "glb", "大写后缀归一");
eq(modelExtensionOf("C:\\w\\a.b.gltf"), "gltf", "反斜杠路径取末段");
eq(modelExtensionOf("noext"), "", "无后缀空串");
eq(modelExtensionOf("dir.v2/file"), "", "目录带点但文件无后缀");
eq(modelExtensionOf("a."), "", "尾点空后缀");
eq(isModelExtension("PLY"), true, "大小写不敏感");
eq(isModelExtension("fbx"), false, "非首版格式");
eq(modelFormatOf("glb"), "gltf", "glb 归 gltf 族");
eq(modelFormatOf("gltf"), "gltf", "gltf 归 gltf 族");
eq(modelFormatOf("obj"), "obj", "obj 族");
eq(modelFormatOf("stl"), "stl", "stl 族");
eq(modelFormatOf("ply"), "ply", "ply 族");
eq(modelFormatOf("fbx"), "", "未知后缀空串");

/* ---- 3. 地址解析 ---- */
eq(
  parseSessionFileAddress("dsh-resource://file/session/sess-1/assets/hero.glb")?.path,
  "assets/hero.glb",
  "session 地址路径"
);
eq(
  parseSessionFileAddress("dsh-resource://file/session/sess-1/assets/hero.glb")?.sessionId,
  "sess-1",
  "session 地址会话"
);
eq(
  parseSessionFileAddress("dsh-resource://file/session/s%201/%E6%A8%A1%E5%9E%8B%20a.glb")?.path,
  "模型 a.glb",
  "逐段编码解码"
);
eq(
  parseSessionFileAddress("dsh-resource://file/session/s/C:/x/a.glb")?.path,
  "C:/x/a.glb",
  "盘符绝对路径保真"
);
eq(
  parseSessionFileAddress("dsh-resource://file/session/s/a.glb?x=1#top")?.path,
  "a.glb",
  "query/fragment 忽略"
);
eq(parseSessionFileAddress("dsh-resource://file/absolute/C:/x/a.glb"), undefined, "absolute scope 不解析");
eq(parseSessionFileAddress("dsh-resource://file/session/"), undefined, "缺会话不解析");
eq(parseSessionFileAddress("dsh-resource://file/session/s"), undefined, "缺路径不解析");
eq(parseSessionFileAddress("dsh-resource://file/session/s/%E0%A4%A"), undefined, "坏编码不解析");
eq(parseSessionFileAddress("https://x/a.glb"), undefined, "非资源地址不解析");
eq(parseSessionFileAddress(undefined), undefined, "缺参安全");

/* ---- 4. glTF 依赖路径安全 ---- */
const accept = (value, expected, message) => {
  const result = gltfDependencyPath(value);
  eq(result.ok, true, message + "（应接受）");
  eq(result.path, expected, message + "（解码结果）");
};
const reject = (value, reason, message) => {
  const result = gltfDependencyPath(value);
  eq(result.ok, false, message + "（应拒绝）");
  eq(result.reason, reason, message + "（拒绝原因）");
};
accept("textures/albedo.png", "textures/albedo.png", "普通相对路径");
accept("textures/albedo.png?v=2#frag", "textures/albedo.png", "剥 query/fragment");
accept("./buffers/scene.bin", "./buffers/scene.bin", "./ 前缀保留");
accept("textures/a%20b.png", "textures/a b.png", "百分号解码");
accept("../shared/a.bin", "../shared/a.bin", "父目录相对路径交给 Host 解析");
reject("", "empty", "空串");
reject("?v=1", "empty", "只有 query");
reject("https://evil/a.bin", "absolute", "http 绝对");
reject("//evil/a.bin", "absolute", "协议相对");
reject("/abs/a.bin", "absolute", "POSIX 绝对");
reject("C:/abs/a.bin", "absolute", "盘符绝对");
reject("\\\\\\\\srv\\\\share\\\\a.bin", "absolute", "UNC/反斜杠开头按绝对路径拒绝");
reject("dir\\\\a.bin", "backslash", "反斜杠路径");
reject("a%5Cb.bin", "backslash", "解码后的反斜杠");
reject("a%00b.bin", "nul", "NUL 字节");
reject("%E0%A4%A", "malformed", "坏百分号编码");
reject("data:application/octet-stream;base64,AA==", "absolute", "data: 由调用方先直通（本函数拒绝）");

/* ---- 5. 上限 / 字节 / 进度 ---- */
eq(sizeDecision(200 * 1024 * 1024, DEFAULT_MODEL_SIZE_LIMIT).ok, true, "等于上限放行");
const tooLarge = sizeDecision(DEFAULT_MODEL_SIZE_LIMIT + 1, DEFAULT_MODEL_SIZE_LIMIT);
eq(tooLarge.ok, false, "超限拒绝");
eq(tooLarge.reason, "too-large", "超限原因");
eq(tooLarge.limit, DEFAULT_MODEL_SIZE_LIMIT, "超限带回上限");
eq(sizeDecision(undefined, DEFAULT_MODEL_SIZE_LIMIT).ok, true, "大小未知放行（进度转不确定态）");
eq(sizeDecision(0, DEFAULT_MODEL_SIZE_LIMIT).ok, true, "空文件由读取阶段判空");
eq(sizeDecision(-1, DEFAULT_MODEL_SIZE_LIMIT).ok, true, "负值视为未知");
eq(clampSizeLimit(1), MODEL_SIZE_LIMIT_MIN, "过小夹到下限");
eq(clampSizeLimit(Number.MAX_SAFE_INTEGER), MODEL_SIZE_LIMIT_MAX, "过大夹到上限");
eq(clampSizeLimit("500"), MODEL_SIZE_LIMIT_MIN, "数字串接受且夹到下限");
eq(clampSizeLimit("524288000"), 524288000, "合法数字串原样");
eq(clampSizeLimit(undefined), DEFAULT_MODEL_SIZE_LIMIT, "非法值回默认");
eq(parseStoredSizeLimit("524288000"), 524288000, "合法偏好");
eq(parseStoredSizeLimit(String(DEFAULT_MODEL_SIZE_LIMIT)), DEFAULT_MODEL_SIZE_LIMIT, "默认值合法");
eq(parseStoredSizeLimit("1"), null, "低于下限视为未设置");
eq(parseStoredSizeLimit("abc"), null, "非数字视为未设置");
eq(parseStoredSizeLimit(""), null, "空串视为未设置");
eq(parseStoredSizeLimit(null), null, "null 安全");
eq(formatBytes(512), "512 B", "字节");
eq(formatBytes(1024), "1 KB", "KB");
eq(formatBytes(200 * 1024 * 1024), "200 MB", "整 MB");
eq(formatBytes(350 * 1024 * 1024), "350 MB", "350MB");
eq(formatBytes(1024 * 1024 * 1024), "1.0 GB", "GB");
eq(formatBytes(undefined), "?", "非法值 ?");
eq(progressPercent(0, 100), 0, "进度 0");
eq(progressPercent(50, 100), 50, "进度 50");
eq(progressPercent(100, 100), 100, "进度满");
eq(progressPercent(150, 100), 100, "进度夹顶");
eq(progressPercent(5, 0), null, "总量 0 转不确定态");
eq(progressPercent(5, undefined), null, "总量未知转不确定态");

/* ---- 6. readModelBytes ---- */
function fakeRemote({ size, version = "v1", chunkLimit = 0, failStat = false, failRead = false, delayMs = 0, reportBytes = true }) {
  const calls = [];
  const statCalls = [];
  const readCalls = [];
  const statValue = () => (reportBytes ? { absolutePath: "/w/a.glb", version, bytes: size } : { absolutePath: "/w/a.glb", version });
  return {
    calls,
    statCalls,
    readCalls,
    async stat(...args) {
      statCalls.push(args);
      if (failStat) return { ok: false, error: { code: "workspace-file/not-found", message: "gone", details: { path: "a.glb" } } };
      return { ok: true, value: statValue() };
    },
    async readBytes(...args) {
      const [, , options, signal] = args;
      readCalls.push(args);
      const { offset = 0, length } = options?.range ?? {};
      calls.push({ offset, length });
      if (chunkLimit > 0 && length > chunkLimit) {
        return { ok: false, error: { code: "workspace-file/too-large", message: "too big", details: { path: "a.glb", limit: chunkLimit } } };
      }
      if (failRead) return { ok: false, error: { code: "gateway/internal", message: "boom", details: {} } };
      if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
      if (signal?.aborted) {
        const error = new Error("aborted");
        error.name = "AbortError";
        throw error;
      }
      const end = Math.min(size, offset + length);
      const data = new Uint8Array(Math.max(0, end - offset));
      for (let i = 0; i < data.length; i++) data[i] = (offset + i) % 251;
      return { ok: true, value: { ...statValue(), offset, data, eof: end >= size } };
    }
  };
}

const assertLocation = (actual, path, message) => {
  eq(JSON.stringify(actual), JSON.stringify({ path }), message);
  assert(actual !== null && typeof actual === "object" && !Array.isArray(actual), message + "（必须为 WorkspaceLocation 对象）");
};

{
  const size = 5 * 1024 * 1024 + 123;
  const remote = fakeRemote({ size });
  const progress = [];
  const result = await readModelBytes({
    remote,
    sessionId: "s",
    path: "/w/a.glb",
    limit: DEFAULT_MODEL_SIZE_LIMIT,
    onProgress: (p) => progress.push(p)
  });
  eq(remote.statCalls.length, 1, "stat 调用一次");
  eq(remote.statCalls[0][0], "s", "stat 首参 sessionId");
  assertLocation(remote.statCalls[0][1], "/w/a.glb", "stat 第二参为 WorkspaceLocation { path: 绝对路径 }");
  eq(remote.statCalls[0].length, 3, "stat 恰三参（sessionId, location, signal）");
  eq(remote.readCalls.length, 3, "readBytes 每窗一次");
  eq(remote.readCalls[0][0], "s", "readBytes 首参 sessionId");
  assertLocation(remote.readCalls[0][1], "/w/a.glb", "readBytes 第二参为 WorkspaceLocation { path: 绝对路径 }");
  eq(JSON.stringify(remote.readCalls[0][2]), JSON.stringify({ range: { offset: 0, length: MODEL_CHUNK_BYTES } }), "readBytes 第三参保留 range 分窗");
  eq(remote.readCalls[0].length, 4, "readBytes 恰四参（sessionId, location, options, signal）");
  assert(remote.readCalls.every((call) => call[1]?.path === "/w/a.glb" && typeof call[1] === "object"), "全部分窗调用均为同一绝对 WorkspaceLocation");
  eq(remote.calls.length, 3, "5MB+ → 3 个分窗（2MB/2MB/余量）");
  eq(remote.calls[0].length, MODEL_CHUNK_BYTES, "首窗 2MiB");
  eq(result.bytes, size, "累计字节完整");
  eq(result.data.byteLength, size, "整块长度");
  eq(result.version, "v1", "version 透传");
  eq(result.data[0], 0, "首字节");
  eq(result.data[size - 1], (size - 1) % 251, "末字节");
  assert(progress.length >= 4, "进度回调至少 4 次（0 + 每窗）");
  eq(progress[0].received, 0, "初始进度 0");
  eq(progress[0].total, size, "初始总量");
  eq(progress[progress.length - 1].received, size, "末次进度等于总量");
}

{
  const remote = fakeRemote({ size: 1024 });
  let caught = null;
  try {
    await readModelBytes({ remote, sessionId: "s", path: "a.glb", limit: DEFAULT_MODEL_SIZE_LIMIT });
  } catch (error) {
    caught = error;
  }
  assert(caught instanceof TypeError, "相对主文件路径被 workspaceLocation 断言拒绝");
  eq(remote.statCalls.length, 0, "非绝对路径不发出 stat");
  eq(remote.readCalls.length, 0, "非绝对路径不发出 readBytes");
}

{
  /* 宿主单窗上限比请求小：读回 details.limit 缩窗重试。 */
  const size = 3 * 1024 * 1024;
  const remote = fakeRemote({ size, chunkLimit: 1024 * 1024 });
  const result = await readModelBytes({ remote, sessionId: "s", path: "/w/a.bin", limit: DEFAULT_MODEL_SIZE_LIMIT });
  eq(result.bytes, size, "缩窗后仍读全");
  eq(remote.calls[0].length, MODEL_CHUNK_BYTES, "首窗按默认申请");
  eq(remote.calls[1].length, 1024 * 1024, "第二窗按宿主上限重试");
  eq(result.data.byteLength, size, "缩窗累计长度");
}

{
  const remote = fakeRemote({ size: 350 * 1024 * 1024 });
  let caught = null;
  try {
    await readModelBytes({ remote, sessionId: "s", path: "/w/city.glb", limit: DEFAULT_MODEL_SIZE_LIMIT });
  } catch (error) {
    caught = error;
  }
  assert(caught instanceof ModelLoadError, "超限抛 ModelLoadError");
  eq(caught.kind, "size", "超限 kind");
  eq(caught.bytes, 350 * 1024 * 1024, "超限带回实际大小");
  eq(caught.limit, DEFAULT_MODEL_SIZE_LIMIT, "超限带回上限");
  eq(remote.calls.length, 0, "超限在读取前拒绝（不发起分窗）");
}

{
  const remote = fakeRemote({ size: 1024 });
  const controller = new AbortController();
  controller.abort();
  let caught = null;
  try {
    await readModelBytes({ remote, sessionId: "s", path: "/w/a.glb", limit: DEFAULT_MODEL_SIZE_LIMIT, signal: controller.signal });
  } catch (error) {
    caught = error;
  }
  eq(caught?.name, "AbortError", "预取消抛 AbortError");
}

{
  const remote = fakeRemote({ size: 0 });
  let caught = null;
  try {
    await readModelBytes({ remote, sessionId: "s", path: "/w/empty.glb", limit: DEFAULT_MODEL_SIZE_LIMIT });
  } catch (error) {
    caught = error;
  }
  eq(caught?.kind, "empty", "空文件 kind=empty");
}

{
  const remote = fakeRemote({ size: 1024, failStat: true });
  let caught = null;
  try {
    await readModelBytes({ remote, sessionId: "s", path: "/w/gone.glb", limit: DEFAULT_MODEL_SIZE_LIMIT });
  } catch (error) {
    caught = error;
  }
  eq(caught?.kind, "read", "stat 失败 kind=read");
  eq(caught?.code, "workspace-file/not-found", "Remote code 保留");
}

{
  /* 宿主不报文件大小：分窗累计超限也要中止（不能无限读）。 */
  const remote = fakeRemote({ size: 3 * 1024 * 1024, reportBytes: false });
  let caught = null;
  try {
    await readModelBytes({ remote, sessionId: "s", path: "/w/big.glb", limit: 1024 * 1024 });
  } catch (error) {
    caught = error;
  }
  eq(caught?.kind, "size", "未知大小 + 累计超限 kind=size");
  eq(caught?.limit, 1024 * 1024, "累计超限带回上限");
  assert(caught.bytes > caught.limit, "累计字节已超上限时中止");
}

{
  const remote = fakeRemote({ size: 1024, failRead: true });
  let caught = null;
  try {
    await readModelBytes({ remote, sessionId: "s", path: "/w/a.glb", limit: DEFAULT_MODEL_SIZE_LIMIT });
  } catch (error) {
    caught = error;
  }
  eq(caught?.kind, "read", "分窗失败 kind=read");
}

{
  const size = 128;
  const remote = fakeRemote({ size });
  const result = await readModelBytes({ remote, sessionId: "s", path: "/w/a.glb", limit: DEFAULT_MODEL_SIZE_LIMIT, chunkBytes: 64 });
  eq(remote.calls.length, 2, "自定义窗长生效");
  eq(result.data.byteLength, size, "小窗累计完整");
}

/* ---- 7. GLB JSON chunk / 压缩检测 ---- */
function makeGlb(jsonText) {
  const encoded = new TextEncoder().encode(jsonText);
  const pad = (4 - (encoded.length % 4)) % 4;
  const jsonLength = encoded.length + pad;
  const total = 12 + 8 + jsonLength;
  const buffer = new Uint8Array(total);
  const view = new DataView(buffer.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonLength, true);
  view.setUint32(16, 0x4e4f534a, true);
  buffer.set(encoded, 20);
  for (let i = 0; i < pad; i++) buffer[20 + encoded.length + i] = 0x20;
  return buffer;
}

const glb = makeGlb('{"asset":{"version":"2.0"},"extensionsRequired":["KHR_draco_mesh_compression"]}');
eq(glbJsonChunk(glb), '{"asset":{"version":"2.0"},"extensionsRequired":["KHR_draco_mesh_compression"]}', "GLB JSON chunk 取出");
eq(glbJsonChunk(new Uint8Array(8)), undefined, "过短不是 GLB");
eq(glbJsonChunk(new TextEncoder().encode('{"asset":{"version":"2.0"}}')), undefined, "纯 JSON 不是 GLB");
const truncated = glb.slice(0, 16);
eq(glbJsonChunk(truncated), undefined, "截断 GLB 返回 undefined");

const draco = gltfCompressionOf(glbJsonChunk(glb));
eq(draco.draco, true, "DRACO 检测");
eq(draco.meshopt, false, "meshopt 未声明");
eq(compressionError(draco)?.kind, "draco", "DRACO 错误 kind");
const meshopt = gltfCompressionOf('{"extensionsUsed":["EXT_meshopt_compression"]}');
eq(meshopt.meshopt, true, "meshopt 检测");
eq(compressionError(meshopt)?.kind, "compressed", "meshopt 错误 kind=compressed");
eq(compressionError(meshopt)?.extension, "EXT_meshopt_compression", "meshopt 扩展名进错误");
eq(gltfCompressionOf("{bad json}").draco, false, "坏 JSON 安全");
eq(compressionError(gltfCompressionOf("{}")), null, "无压缩不抛错");

/* ---- 8. glTF 外部依赖清单 ---- */
const external = gltfExternalReferences({
  buffers: [{ uri: "scene.bin" }, { uri: "data:application/octet-stream;base64,AA==" }, {}],
  images: [{ uri: "tex/a.png" }, { uri: "data:image/png;base64,AA==" }, { bufferView: 0, mimeType: "image/png" }]
});
eq(external.length, 2, "仅外部引用（data:/bufferView 不计）");
eq(external[0].kind, "buffer", "缓冲引用");
eq(external[0].uri, "scene.bin", "缓冲 uri");
eq(external[1].kind, "image", "贴图引用");
eq(external[1].uri, "tex/a.png", "贴图 uri");
eq(gltfExternalReferences(null).length, 0, "缺 JSON 安全");
eq(isDataUri("DATA:image/png;base64,AA=="), true, "data: 判定大小写不敏感");
eq(isDataUri("tex/a.png"), false, "普通路径不是 data:");

/* ---- 9. 视图态总线 ---- */
{
  const bus = createModelViewBus();
  eq(bus.getSnapshot("t1"), MODEL_VIEW_EMPTY, "缺省快照共用 frozen 空态");
  eq(bus.getSnapshot("t1"), bus.getSnapshot("t1"), "同 tab 快照引用稳定");
  const seen = [];
  const off = bus.subscribe("t1", () => seen.push(bus.getSnapshot("t1")));
  bus.patch("t1", { ready: true });
  eq(seen.length, 1, "patch 通知订阅者");
  eq(seen[0].ready, true, "新态可见");
  bus.patch("t1", { ready: true });
  eq(seen.length, 1, "等值 patch 不重复通知");
  bus.patch("t1", { wireframe: true, grid: false });
  eq(bus.getSnapshot("t1").wireframe, true, "线框写入");
  eq(bus.getSnapshot("t1").grid, false, "网格写入");
  off();
  bus.patch("t1", { ready: false });
  eq(seen.length, 2, "退订后不再通知");

  const commands = [];
  const stop = bus.onCommand("t1", (command) => commands.push(command.kind));
  bus.command("t1", "reset");
  eq(commands.join(","), "reset", "命令送达");
  stop();
  bus.command("t1", "reset");
  eq(commands.length, 1, "命令退订生效");

  bus.setCamera("t1", { position: [1, 2, 3], target: [0, 0, 0] });
  eq(bus.getCamera("t1").position.join(","), "1,2,3", "相机存取");
  bus.setCamera("t1", null);
  eq(bus.getCamera("t1"), undefined, "相机清除");

  bus.forget("t1");
  eq(bus.getSnapshot("t1"), MODEL_VIEW_EMPTY, "forget 复位");
  eq(bus.getCamera("t1"), undefined, "forget 清相机");
  bus.patch(null, { ready: true });
  eq(bus.getSnapshot(null), MODEL_VIEW_EMPTY, "缺 tab id 不落记录");
}

/* 自动环绕开关（视图态第四项；默认开、可关、forget 复位） */
{
  const bus = createModelViewBus();
  eq(MODEL_VIEW_EMPTY.orbit, true, "空态默认自动环绕开");
  eq(bus.getSnapshot("o1").orbit, true, "新 tab 继承默认环绕开");
  const seen = [];
  const off = bus.subscribe("o1", () => seen.push(bus.getSnapshot("o1").orbit));
  bus.patch("o1", { orbit: false });
  eq(seen.join(","), "false", "环绕开关写入即通知");
  eq(bus.getSnapshot("o1").orbit, false, "环绕关写入");
  bus.patch("o1", { orbit: true });
  eq(bus.getSnapshot("o1").orbit, true, "环绕开写入");
  off();
  bus.forget("o1");
  eq(bus.getSnapshot("o1"), MODEL_VIEW_EMPTY, "forget 后回到默认环绕开");
}

/* 自动环绕的时间基 delta：关闭时走默认帧基、开启时夹到单帧上限 */
eq(orbitDeltaSeconds(false, 0.016), null, "未开启环绕 → null（OrbitControls 默认帧基）");
eq(orbitDeltaSeconds(true, 0.016), 0.016, "环绕 delta 直通");
eq(orbitDeltaSeconds(true, 5), 0.1, "环绕 delta 单帧上限 0.1s");
eq(orbitDeltaSeconds(true, Number.NaN), 0, "非法 delta → 0");
eq(orbitDeltaSeconds(true, -1), 0, "负 delta → 0");

/* ---- 10. 缺失贴图占位 PNG（1x1 中性灰，可解码） ---- */
{
  const base64 = MISSING_TEXTURE_DATA_URL.slice(MISSING_TEXTURE_DATA_URL.indexOf(",") + 1);
  const bytes = Uint8Array.from(Buffer.from(base64, "base64"));
  eq([...bytes.slice(0, 8)].join(","), "137,80,78,71,13,10,26,10", "PNG 签名");
  const view = new DataView(bytes.buffer);
  eq(String.fromCharCode(...bytes.slice(12, 16)), "IHDR", "IHDR 块");
  eq(view.getUint32(16), 1, "宽度 1");
  eq(view.getUint32(20), 1, "高度 1");
  /* 解 IDAT，确认像素是中性灰且不透明（缺失贴图应降级为灰模，而不是透明/异色）。 */
  let at = 8;
  let pixel = null;
  while (at + 8 <= bytes.length) {
    const length = view.getUint32(at);
    const type = String.fromCharCode(...bytes.slice(at + 4, at + 8));
    if (type === "IDAT") {
      const raw = new Uint8Array(inflateSync(bytes.slice(at + 8, at + 8 + length)));
      pixel = [...raw];
      break;
    }
    at += 12 + length;
  }
  eq(pixel?.join(","), "0,150,150,150,255", "1x1 不透明中性灰像素（filter,R,G,B,A）");
}

/* ---- 11. 新字典键 zh/en 对齐（官方 locale 检查要求） ---- */
{
  const zhKeys = Object.keys(dictionaries.zh).sort();
  const enKeys = Object.keys(dictionaries.en).sort();
  eq(zhKeys.join(","), enKeys.join(","), "zh/en 键集合一致");
  for (const key of zhKeys.filter((key) => key.startsWith("mp."))) {
    assert(typeof dictionaries.en[key] === "string" && dictionaries.en[key] !== "", `en 缺 ${key}`);
    assert(typeof dictionaries.zh[key] === "string" && dictionaries.zh[key] !== "", `zh 缺 ${key}`);
  }
  assert(zhKeys.some((key) => key === "mp.title"), "mp.title 已注册");
  assert(zhKeys.includes("mp.orbit"), "mp.orbit 已注册（自动环绕工具）");
}

console.log("\nALL MODEL-PREVIEW SMOKE TESTS PASSED");
