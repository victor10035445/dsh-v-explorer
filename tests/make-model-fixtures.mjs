/**
 * make-model-fixtures.mjs — 3D 预览的样本夹具生成器（可重复生成，不依赖 Blender）。
 *
 * 小样本（默认输出到 tests/fixtures/models/，入库）：
 *   cube.glb            GLB，内嵌 BIN chunk
 *   cube.gltf+cube.bin  外置缓冲（相对路径依赖）
 *   toy.gltf+toy.bin+textures/albedo.png   带外置贴图的模型
 *   missing-texture.gltf                   引用不存在的贴图（降级仅几何验收）
 *   draco.gltf                             声明 KHR_draco_mesh_compression（压缩提示验收）
 *   cube.obj / cube.stl / cube.ply         文本/二进制几何格式
 *   corrupt.obj                            损坏文本（统一错误态验收）
 *   empty.gltf                             空场景（无几何验收）
 *
 * 大样本（--large <dir>，不入库；上限/进度/取消验收用）：
 *   large-80mb.glb    合法 GLB，BIN chunk 填充到 ~80MB（解析只读引用区间）
 *   large-350mb.glb   同上，~350MB（默认上限 200MB，应被预检拒绝）
 *
 * 运行：node tests/make-model-fixtures.mjs [--large <输出目录>]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");

/* ---- 单位立方体几何 ---- */

const CORNERS = [
  [-0.5, -0.5, -0.5],
  [0.5, -0.5, -0.5],
  [0.5, 0.5, -0.5],
  [-0.5, 0.5, -0.5],
  [-0.5, -0.5, 0.5],
  [0.5, -0.5, 0.5],
  [0.5, 0.5, 0.5],
  [-0.5, 0.5, 0.5]
];

/* 外法线逆时针绕序（从外部看 CCW；反了会被 back-face culling 掉）。 */
const TRIANGLES = [
  [0, 3, 2], [0, 2, 1], // -Z
  [4, 5, 6], [4, 6, 7], // +Z
  [0, 1, 5], [0, 5, 4], // -Y
  [3, 7, 6], [3, 6, 2], // +Y
  [0, 4, 7], [0, 7, 3], // -X
  [1, 2, 6], [1, 6, 5] // +X
];

/** 位置 float32（96B）+ 索引 uint16（72B）。 */
function cubeBin() {
  const positions = new Float32Array(CORNERS.flat());
  const indices = new Uint16Array(TRIANGLES.flat());
  const bin = new Uint8Array(positions.byteLength + indices.byteLength);
  bin.set(new Uint8Array(positions.buffer), 0);
  bin.set(new Uint8Array(indices.buffer), positions.byteLength);
  return bin;
}

/** glTF JSON（buffers 首项由调用方补 uri 或 byteLength）。 */
function cubeJson({ images, textures, material, extensionsUsed, extensionsRequired } = {}) {
  const json = {
    asset: { version: "2.0", generator: "dsh-v-explorer fixture" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: "Cube" }],
    meshes: [
      {
        name: "Cube",
        primitives: [
          {
            attributes: { POSITION: 0 },
            indices: 1,
            ...(material === undefined ? {} : { material: 0 })
          }
        ]
      }
    ],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 8,
        type: "VEC3",
        min: [-0.5, -0.5, -0.5],
        max: [0.5, 0.5, 0.5]
      },
      { bufferView: 1, componentType: 5123, count: 36, type: "SCALAR" }
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 96, target: 34962 },
      { buffer: 0, byteOffset: 96, byteLength: 72, target: 34963 }
    ]
  };
  if (images !== undefined) json.images = images;
  if (textures !== undefined) json.textures = textures;
  if (material !== undefined) json.materials = [material];
  if (extensionsUsed !== undefined) json.extensionsUsed = extensionsUsed;
  if (extensionsRequired !== undefined) json.extensionsRequired = extensionsRequired;
  return json;
}

/* ---- GLB 封装 ---- */

function padTo4(bytes, fill) {
  const pad = (4 - (bytes.length % 4)) % 4;
  if (pad === 0) return bytes;
  const out = new Uint8Array(bytes.length + pad);
  out.set(bytes);
  out.fill(fill, bytes.length);
  return out;
}

function makeGlb(json, bin) {
  const jsonChunk = padTo4(new TextEncoder().encode(JSON.stringify(json)), 0x20);
  const binChunk = padTo4(bin, 0);
  const total = 12 + 8 + jsonChunk.length + (binChunk.length > 0 ? 8 + binChunk.length : 0);
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonChunk.length, true);
  view.setUint32(16, 0x4e4f534a, true);
  out.set(jsonChunk, 20);
  let at = 20 + jsonChunk.length;
  if (binChunk.length > 0) {
    view.setUint32(at, binChunk.length, true);
    view.setUint32(at + 4, 0x004e4942, true);
    out.set(binChunk, at + 8);
    at += 8 + binChunk.length;
  }
  return out;
}

/* ---- PNG（4x4 纯色，用于贴图依赖） ---- */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** 4x4 RGBA 纯色 PNG（红底，带一条蓝角，便于肉眼确认贴图生效）。 */
function makePng(size = 4, rgb = [220, 70, 60]) {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, size);
  view.setUint32(4, size);
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA
  const raw = new Uint8Array((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    const row = y * (size * 4 + 1);
    raw[row] = 0; // filter none
    for (let x = 0; x < size; x++) {
      const at = row + 1 + x * 4;
      const corner = x >= size - 1 && y >= size - 1;
      raw[at] = corner ? 60 : rgb[0];
      raw[at + 1] = corner ? 110 : rgb[1];
      raw[at + 2] = corner ? 220 : rgb[2];
      raw[at + 3] = 255;
    }
  }
  const ihdr = pngChunk("IHDR", header);
  const idat = pngChunk("IDAT", deflateSync(raw));
  const iend = pngChunk("IEND", new Uint8Array(0));
  const out = new Uint8Array(8 + ihdr.length + idat.length + iend.length);
  out.set([137, 80, 78, 71, 13, 10, 26, 10]);
  out.set(ihdr, 8);
  out.set(idat, 8 + ihdr.length);
  out.set(iend, 8 + ihdr.length + idat.length);
  return out;
}

/* ---- 文本格式 ---- */

function objText() {
  const lines = ["# dsh-v-explorer fixture: unit cube"];
  for (const [x, y, z] of CORNERS) lines.push(`v ${x} ${y} ${z}`);
  lines.push("vn 0 0 1");
  for (const [a, b, c] of TRIANGLES) lines.push(`f ${a + 1}//1 ${b + 1}//1 ${c + 1}//1`);
  return lines.join("\n") + "\n";
}

function stlText() {
  const lines = ["solid cube"];
  for (const [a, b, c] of TRIANGLES) {
    const [p0, p1, p2] = [CORNERS[a], CORNERS[b], CORNERS[c]];
    const u = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
    const v = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const length = Math.hypot(...n) || 1;
    lines.push(`  facet normal ${(n[0] / length).toFixed(4)} ${(n[1] / length).toFixed(4)} ${(n[2] / length).toFixed(4)}`);
    lines.push("    outer loop");
    for (const point of [p0, p1, p2]) lines.push(`      vertex ${point[0]} ${point[1]} ${point[2]}`);
    lines.push("    endloop", "  endfacet");
  }
  lines.push("endsolid cube");
  return lines.join("\n") + "\n";
}

function plyText() {
  const lines = [
    "ply",
    "format ascii 1.0",
    "comment dsh-v-explorer fixture: unit cube",
    `element vertex ${CORNERS.length}`,
    "property float x",
    "property float y",
    "property float z",
    `element face ${TRIANGLES.length}`,
    "property list uchar int vertex_indices",
    "end_header"
  ];
  for (const [x, y, z] of CORNERS) lines.push(`${x} ${y} ${z}`);
  for (const [a, b, c] of TRIANGLES) lines.push(`3 ${a} ${b} ${c}`);
  return lines.join("\n") + "\n";
}

/* ---- 输出 ---- */

const bin = cubeBin();
const smallDir = join(root, "tests", "fixtures", "models");

function write(dir, name, data) {
  const target = join(dir, name);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, data);
  return target;
}

mkdirSync(smallDir, { recursive: true });
const glbJson = cubeJson();
glbJson.buffers = [{ byteLength: bin.length }];
write(smallDir, "cube.glb", makeGlb(glbJson, bin));

const externalJson = cubeJson();
externalJson.buffers = [{ uri: "cube.bin", byteLength: bin.length }];
write(smallDir, "cube.gltf", JSON.stringify(externalJson, null, 2));
write(smallDir, "cube.bin", bin);

const toyJson = cubeJson({
  material: {
    name: "Albedo",
    pbrMetallicRoughness: {
      baseColorTexture: { index: 0 },
      metallicFactor: 0,
      roughnessFactor: 0.8
    }
  },
  images: [{ uri: "textures/albedo.png" }],
  textures: [{ source: 0 }]
});
toyJson.buffers = [{ uri: "toy.bin", byteLength: bin.length }];
write(smallDir, "toy.gltf", JSON.stringify(toyJson, null, 2));
write(smallDir, "toy.bin", bin);
write(smallDir, "textures/albedo.png", makePng());

const missingJson = cubeJson();
missingJson.buffers = [{ uri: "toy.bin", byteLength: bin.length }];
missingJson.materials = [
  { name: "Missing", pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }
];
missingJson.images = [{ uri: "textures/nope.png" }];
missingJson.textures = [{ source: 0 }];
missingJson.meshes[0].primitives[0].material = 0;
write(smallDir, "missing-texture.gltf", JSON.stringify(missingJson, null, 2));

const dracoJson = {
  asset: { version: "2.0", generator: "dsh-v-explorer fixture" },
  scene: 0,
  scenes: [{ nodes: [0] }],
  nodes: [{ mesh: 0 }],
  meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
  accessors: [{ componentType: 5126, count: 3, type: "VEC3" }],
  extensionsUsed: ["KHR_draco_mesh_compression"],
  extensionsRequired: ["KHR_draco_mesh_compression"]
};
write(smallDir, "draco.gltf", JSON.stringify(dracoJson, null, 2));

const emptyJson = { asset: { version: "2.0", generator: "dsh-v-explorer fixture" }, scenes: [{}] };
write(smallDir, "empty.gltf", JSON.stringify(emptyJson, null, 2));

write(smallDir, "cube.obj", objText());
write(smallDir, "cube.stl", stlText());
write(smallDir, "cube.ply", plyText());
const corrupt = new Uint8Array(96);
for (let i = 0; i < corrupt.length; i++) corrupt[i] = (i * 37 + 11) % 256;
write(smallDir, "corrupt.obj", corrupt);

if (process.argv.includes("--large")) {
  const index = process.argv.indexOf("--large");
  const target = resolve(process.argv[index + 1] ?? join(root, ".dsh-v-explorer", "model-fixtures"));
  mkdirSync(target, { recursive: true });
  const makeLarge = (name, totalBytes) => {
    /* 合法 GLB：BIN chunk 扩到目标体积，bufferView 仍只引用前 168B。 */
    const padded = new Uint8Array(totalBytes);
    padded.set(bin, 0);
    const json = cubeJson();
    json.buffers = [{ byteLength: padded.length }];
    const glb = makeGlb(json, padded);
    write(target, name, glb);
    return glb.length;
  };
  const eighty = makeLarge("large-80mb.glb", 80 * 1024 * 1024);
  const huge = makeLarge("large-350mb.glb", 350 * 1024 * 1024);
  console.log(`large fixtures → ${target}`);
  console.log(`  large-80mb.glb  ${(eighty / (1024 * 1024)).toFixed(1)} MB`);
  console.log(`  large-350mb.glb ${(huge / (1024 * 1024)).toFixed(1)} MB`);
}

console.log(`model fixtures → ${smallDir}`);
