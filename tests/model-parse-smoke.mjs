/**
 * 3D 解析冒烟测试（node 内跑 three 的 loader 路径；不建 WebGL 视口）：
 *  1. cube.glb / cube.gltf（外置 .bin）/ cube.obj / cube.stl / cube.ply 都能解析出
 *     可渲染对象，包围盒约 1×1×1（验证格式分派、GLB JSON+BIN、外部缓冲依赖读取）
 *  2. draco.gltf 在解析前给出 DRACO 明确错误（不落到 GLTFLoader 的笼统失败）
 *  3. corrupt.obj 进统一错误态（empty/parse 皆可）
 *  4. empty.gltf 报 empty
 *  5. cube.gltf 的 .bin 读取失败 → deps 错误并带回缺失名
 * 运行：node tests/model-parse-smoke.mjs（需要 pnpm install 过，three 在 node_modules）
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseModelObject } from "../src/model-three.mjs";
import { ModelLoadError, gltfCompressionOf, glbJsonChunk } from "../src/model-preview-shared.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = join(here, "fixtures", "models");
const bytesOf = (name) => new Uint8Array(readFileSync(join(fixtures, name)));

/* three 的 FileLoader 在读取外置 .bin 时构造 ProgressEvent（浏览器内建，node 无）。 */
if (typeof globalThis.ProgressEvent === "undefined") {
  globalThis.ProgressEvent = class ProgressEvent extends Event {
    constructor(type, init = {}) {
      super(type);
      this.lengthComputable = init.lengthComputable === true;
      this.loaded = init.loaded ?? 0;
      this.total = init.total ?? 0;
    }
  };
}

const assert = (cond, message) => {
  if (!cond) throw new Error("FAIL: " + message);
};
const eq = (actual, expected, message) =>
  assert(actual === expected, message + `（actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}）`);

/** 夹具目录读取器：模拟 workspaceFiles.readBytes(baseFile) 的相对路径解析。 */
function fixtureReader(sessionRoot = fixtures) {
  return async (relativePath) => {
    const target = resolve(sessionRoot, relativePath);
    if (!target.startsWith(resolve(sessionRoot))) throw new Error("outside fixture root");
    return { data: new Uint8Array(readFileSync(target)), absolutePath: target };
  };
}

/** 统计对象树里的网格数。 */
function countMeshes(root) {
  let count = 0;
  root.traverse((node) => {
    if (node.isMesh) count += 1;
  });
  return count;
}

/** 包围盒尺寸（three 的 Box3 由对象树几何算出）。 */
async function boxOf(root) {
  const { THREE } = await import("../src/model-three.mjs");
  const box = new THREE.Box3().setFromObject(root);
  const size = box.getSize(new THREE.Vector3());
  return [size.x, size.y, size.z];
}

async function parseFixture(name, extension) {
  return parseModelObject({
    extension,
    bytes: bytesOf(name),
    readDependency: fixtureReader(),
    onDependency: () => {}
  });
}

/* 1. 五种格式都能解析 */
{
  const glb = await parseFixture("cube.glb", "glb");
  eq(countMeshes(glb.root), 1, "cube.glb → 1 mesh");
  const size = await boxOf(glb.root);
  assert(size.every((value) => Math.abs(value - 1) < 1e-6), `cube.glb 包围盒 1×1×1（actual=${size.join(",")}）`);
  eq(glb.missing.length, 0, "cube.glb 无缺失依赖");

  const gltf = await parseFixture("cube.gltf", "gltf");
  eq(countMeshes(gltf.root), 1, "cube.gltf（外部 .bin）→ 1 mesh");
  const gltfSize = await boxOf(gltf.root);
  assert(gltfSize.every((value) => Math.abs(value - 1) < 1e-6), `cube.gltf 包围盒 1×1×1（actual=${gltfSize.join(",")}）`);

  const obj = await parseFixture("cube.obj", "obj");
  eq(countMeshes(obj.root), 1, "cube.obj → 1 mesh");

  const stl = await parseFixture("cube.stl", "stl");
  eq(countMeshes(stl.root), 1, "cube.stl → 1 mesh");
  const stlSize = await boxOf(stl.root);
  assert(stlSize.every((value) => Math.abs(value - 1) < 1e-6), `cube.stl 包围盒 1×1×1（actual=${stlSize.join(",")}）`);

  const ply = await parseFixture("cube.ply", "ply");
  eq(countMeshes(ply.root), 1, "cube.ply → 1 mesh");
  const plySize = await boxOf(ply.root);
  assert(plySize.every((value) => Math.abs(value - 1) < 1e-6), `cube.ply 包围盒 1×1×1（actual=${plySize.join(",")}）`);
}

/* 2. DRACO 前置检测 */
{
  const text = bytesOf("draco.gltf");
  eq(gltfCompressionOf(new TextDecoder().decode(text)).draco, true, "draco.gltf 声明 DRACO");
  let caught = null;
  try {
    await parseFixture("draco.gltf", "gltf");
  } catch (error) {
    caught = error;
  }
  assert(caught instanceof ModelLoadError, "DRACO 抛 ModelLoadError");
  eq(caught.kind, "draco", "DRACO kind");
}

/* 3. 损坏 obj → 统一错误态（three 的 OBJLoader 会对垃圾行刷 console，这里静音） */
{
  let caught = null;
  const warn = console.warn;
  const error = console.error;
  console.warn = () => {};
  console.error = () => {};
  try {
    await parseFixture("corrupt.obj", "obj");
  } catch (failure) {
    caught = failure;
  } finally {
    console.warn = warn;
    console.error = error;
  }
  assert(caught instanceof ModelLoadError, "损坏 obj 抛 ModelLoadError");
  assert(["parse", "empty"].includes(caught.kind), `损坏 obj kind ∈ {parse,empty}（actual=${caught?.kind}）`);
}

/* 4. 空场景 */
{
  let caught = null;
  try {
    await parseFixture("empty.gltf", "gltf");
  } catch (error) {
    caught = error;
  }
  eq(caught?.kind, "empty", "empty.gltf kind=empty");
}

/* 5. 外部缓冲读取失败 → deps 错误（带回缺失名） */
{
  let caught = null;
  try {
    await parseModelObject({
      extension: "gltf",
      bytes: bytesOf("cube.gltf"),
      readDependency: async () => {
        throw new Error("gone");
      }
    });
  } catch (error) {
    caught = error;
  }
  eq(caught?.kind, "deps", "缺 .bin → deps");
  assert(Array.isArray(caught?.missing) && caught.missing.includes("cube.bin"), "缺失名带回 cube.bin");
}

/* 6. GLB 头部完整性：fixture 自检（防止夹具被误改成无效文件） */
{
  const glb = bytesOf("cube.glb");
  const json = glbJsonChunk(glb);
  assert(typeof json === "string" && json.includes('"asset"'), "cube.glb JSON chunk 可读");
  const parsed = JSON.parse(json);
  eq(parsed.buffers[0].byteLength, 168, "cube.glb 内嵌 BIN 长度");
}

console.log("\nALL MODEL-PARSE SMOKE TESTS PASSED");
