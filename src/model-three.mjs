/**
 * model-three.mjs — three.js 集成层（渲染器体专用；node 只做解析级验证）。
 *
 * 分工：
 *  - 视口：WebGLRenderer（透明底，背景交给宿主主题令牌）+ 相机 + 灯光 + 网格 + OrbitControls
 *  - 解析：按格式族分派 GLTFLoader / OBJLoader / STLLoader / PLYLoader；`.gltf` 的
 *    外部 `.bin`/贴图经 `readDependency`（workspaceFiles.readBytes + baseFile）读入，
 *    以 blob URL 交给 GLTFLoader 的 LoadingManager（与官方 html read-relative 同路），
 *    缺失贴图替换为 1x1 透明 PNG（降级仅几何），缺失缓冲则明确失败。
 *  - 场景：包围盒自适应取景、线框切换、网格地面、相机姿态存取、卸载 dispose。
 *
 * three 以 tree-shaking 精度引入（design D7）：只 import 核心命名空间 + 四个
 * loader + OrbitControls；DRACO/KTX2/meshopt 解码器不引入（压缩模型走明确提示）。
 */
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { OBJLoader } from "three/examples/jsm/loaders/OBJLoader.js";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";
import { PLYLoader } from "three/examples/jsm/loaders/PLYLoader.js";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import {
  ModelLoadError,
  MISSING_TEXTURE_DATA_URL,
  MODEL_ORBIT_PERIOD_SECONDS,
  compressionError,
  glbJsonChunk,
  gltfCompressionOf,
  gltfDependencyPath,
  gltfExternalReferences,
  isDataUri,
  modelExtensionOf,
  modelFormatOf,
  orbitDeltaSeconds
} from "./model-preview-shared.mjs";

const GRID_BASE_SIZE = 20;
const FALLBACK_MATERIAL_COLOR = 0x9aa7b4;

/** 解码 UTF-8 文本字节（模型文本格式）。 */
function decodeText(bytes) {
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

/** 是否 GLB 容器（"glTF" magic）。 */
export function isGlbBytes(bytes) {
  return bytes instanceof Uint8Array && bytes.byteLength >= 4
    && bytes[0] === 0x67 && bytes[1] === 0x6c && bytes[2] === 0x54 && bytes[3] === 0x46;
}

/** 字节 → 可被 GLTFLoader 取用的 URL（浏览器 blob:；node 验证回退 data:）。 */
function binaryUrl(bytes, mimeType) {
  const canBlob = typeof document !== "undefined" && typeof URL !== "undefined"
    && typeof URL.createObjectURL === "function" && typeof Blob === "function";
  if (canBlob) {
    const url = URL.createObjectURL(new Blob([bytes], { type: mimeType }));
    return { url, revoke: () => URL.revokeObjectURL(url) };
  }
  let binary = "";
  const step = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += step) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + step));
  }
  const base64 = typeof btoa === "function" ? btoa(binary) : Buffer.from(bytes).toString("base64");
  return { url: `data:${mimeType};base64,${base64}`, revoke: () => {} };
}

/** 依赖 MIME：缓冲一律二进制流，贴图按后缀猜。 */
function dependencyMime(reference, path) {
  if (reference.kind === "buffer") return "application/octet-stream";
  const extension = modelExtensionOf(path);
  const known = {
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    webp: "image/webp",
    gif: "image/gif",
    bmp: "image/bmp",
    ktx2: "image/ktx2"
  };
  return known[extension] ?? "application/octet-stream";
}

/** 解析期的 abort 错误。 */
function abortError() {
  const error = new Error("aborted");
  error.name = "AbortError";
  return error;
}

/**
 * 收集 glTF 外部依赖并映射为可读 URL。
 * @param {object} json 已解析的 glTF JSON
 * @param {(relativePath: string) => Promise<{data: Uint8Array, absolutePath?: string}>} readDependency
 * @param {(absolutePath: string) => void=} onDependency 成功读取后声明资源依赖
 * @returns {Promise<{urls: Map<string, string>, missingImages: string[], missingBuffers: string[], revoke: () => void}>}
 */
async function collectGltfDependencies(json, readDependency, onDependency) {
  const urls = new Map();
  const missingImages = [];
  const missingBuffers = [];
  const revokers = [];
  try {
    for (const reference of gltfExternalReferences(json)) {
      const resolved = gltfDependencyPath(reference.uri);
      if (!resolved.ok) {
        if (reference.kind === "image") {
          urls.set(reference.uri, MISSING_TEXTURE_DATA_URL);
          missingImages.push(reference.uri);
        } else {
          missingBuffers.push(reference.uri);
        }
        continue;
      }
      try {
        const value = await readDependency(resolved.path);
        if (typeof value?.absolutePath === "string") onDependency?.(value.absolutePath);
        const data = value?.data instanceof Uint8Array ? value.data : new Uint8Array(0);
        const made = binaryUrl(data, dependencyMime(reference, resolved.path));
        revokers.push(made.revoke);
        urls.set(reference.uri, made.url);
      } catch {
        if (reference.kind === "image") {
          urls.set(reference.uri, MISSING_TEXTURE_DATA_URL);
          missingImages.push(resolved.path);
        } else {
          missingBuffers.push(resolved.path);
        }
      }
    }
  } catch (error) {
    for (const revoke of revokers) revoke();
    throw error;
  }
  return { urls, missingImages, missingBuffers, revoke: () => { for (const revoke of revokers) revoke(); } };
}

/** 解析 glTF/GLB（含外部依赖声明与降级）。 */
async function parseGltf(extension, bytes, readDependency, onDependency, signal) {
  if (signal?.aborted) throw abortError();
  const glb = extension === "glb" || isGlbBytes(bytes);
  let jsonText;
  let arrayBuffer;
  if (glb) {
    if (!isGlbBytes(bytes)) throw new ModelLoadError("parse", "not a GLB container");
    jsonText = glbJsonChunk(bytes);
    if (jsonText === undefined) throw new ModelLoadError("parse", "GLB JSON chunk is missing or truncated");
    arrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  } else {
    jsonText = decodeText(bytes);
  }
  const compression = compressionError(gltfCompressionOf(jsonText));
  if (compression) throw compression;
  let json;
  try {
    json = JSON.parse(jsonText);
  } catch (error) {
    throw new ModelLoadError("parse", `invalid glTF JSON: ${error?.message ?? error}`);
  }
  const dependencies = await collectGltfDependencies(json, readDependency, onDependency);
  if (dependencies.missingBuffers.length > 0) {
    dependencies.revoke();
    throw new ModelLoadError("deps", "glTF buffer dependencies are missing", {
      missing: dependencies.missingBuffers
    });
  }
  if (signal?.aborted) {
    dependencies.revoke();
    throw abortError();
  }
  const manager = new THREE.LoadingManager();
  manager.setURLModifier((url) => dependencies.urls.get(url) ?? url);
  const loader = new GLTFLoader(manager);
  try {
    const gltf = await loader.parseAsync(glb ? arrayBuffer : jsonText, "");
    return { root: gltf.scene ?? gltf.scenes?.[0], missing: dependencies.missingImages };
  } catch (error) {
    throw error instanceof ModelLoadError ? error : new ModelLoadError("parse", error?.message ?? String(error));
  } finally {
    dependencies.revoke();
  }
}

/** 统计对象树里的可绘制图元（点/线/三角形）；全为 0 视为没有几何。 */
function drawableCounts(root) {
  const counts = { points: 0, lines: 0, triangles: 0 };
  root.traverse((node) => {
    const geometry = node.geometry;
    if (!geometry) return;
    const position = geometry.getAttribute?.("position");
    if (!position || position.count === 0) return;
    const index = typeof geometry.getIndex === "function" ? geometry.getIndex() : undefined;
    const vertices = index ? index.count : position.count;
    if (node.isPoints) counts.points += position.count;
    else if (node.isLine || node.isLineSegments || node.isLineLoop) counts.lines += vertices;
    else counts.triangles += Math.floor(vertices / 3);
  });
  return counts;
}

/** 无材质几何的兜底材质（STL/PLY 常缺材质与法线朝向）。 */
function fallbackMaterial() {
  return new THREE.MeshStandardMaterial({
    color: FALLBACK_MATERIAL_COLOR,
    metalness: 0.05,
    roughness: 0.62,
    side: THREE.DoubleSide
  });
}

/** 把 BufferGeometry 包成可渲染网格。 */
function meshOf(geometry, { vertexColors = false } = {}) {
  if (!geometry?.getAttribute?.("position") || geometry.getAttribute("position").count === 0) {
    throw new ModelLoadError("empty", "geometry has no vertices");
  }
  geometry.computeVertexNormals?.();
  const material = fallbackMaterial();
  if (vertexColors && geometry.getAttribute("color")) material.vertexColors = true;
  return new THREE.Mesh(geometry, material);
}

/**
 * 解析模型字节为可渲染对象。
 * @param {object} options
 * @param {string} options.extension 文件后缀（glb/gltf/obj/stl/ply）
 * @param {Uint8Array} options.bytes 完整文件字节
 * @param {(relativePath: string) => Promise<{data: Uint8Array, absolutePath?: string}>} options.readDependency
 * @param {(absolutePath: string) => void=} options.onDependency
 * @param {AbortSignal=} options.signal
 * @returns {Promise<{root: import("three").Object3D, missing: string[]}>}
 */
export async function parseModelObject({ extension, bytes, readDependency, onDependency, signal }) {
  const format = modelFormatOf(extension);
  if (format === "") throw new ModelLoadError("parse", `unsupported model suffix "${extension}"`);
  if (signal?.aborted) throw abortError();
  let result;
  if (format === "gltf") {
    result = await parseGltf(extension, bytes, readDependency, onDependency, signal);
    if (!result.root) throw new ModelLoadError("empty", "glTF has no scene");
  } else if (format === "obj") {
    let root;
    try {
      root = new OBJLoader().parse(decodeText(bytes));
    } catch (error) {
      throw new ModelLoadError("parse", error?.message ?? String(error));
    }
    if (!root?.children?.length) throw new ModelLoadError("empty", "OBJ has no geometry");
    result = { root, missing: [] };
  } else if (format === "stl") {
    let geometry;
    try {
      geometry = new STLLoader().parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    } catch (error) {
      throw new ModelLoadError("parse", error?.message ?? String(error));
    }
    result = { root: meshOf(geometry), missing: [] };
  } else {
    let geometry;
    try {
      geometry = new PLYLoader().parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    } catch (error) {
      throw new ModelLoadError("parse", error?.message ?? String(error));
    }
    result = { root: meshOf(geometry, { vertexColors: true }), missing: [] };
  }
  const counts = drawableCounts(result.root);
  if (counts.points + counts.lines + counts.triangles === 0) {
    disposeObject(result.root);
    throw new ModelLoadError("empty", "model contains no drawable geometry");
  }
  return result;
}

/* ------------------------------------------------------------------ *
 * 视口
 * ------------------------------------------------------------------ */

/**
 * 建立一个可复用视口：透明底 canvas、相机、灯光、网格地面、OrbitControls、
 * 按需渲染循环、容器尺寸响应。
 * @param {HTMLElement} container
 * @param {{onCameraChange?: (state: {position: number[], target: number[]}) => void}=} options
 */
export function createViewport(container, options = {}) {
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({
      alpha: true,
      antialias: true,
      powerPreference: "high-performance",
      preserveDrawingBuffer: options.preserveDrawingBuffer === true
    });
  } catch (error) {
    throw new ModelLoadError("webgl", error?.message ?? String(error));
  }
  renderer.setClearAlpha(0);
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1;
  renderer.setPixelRatio(Math.min(typeof window === "undefined" ? 1 : window.devicePixelRatio || 1, 2));
  renderer.domElement.style.display = "block";
  renderer.domElement.style.width = "100%";
  renderer.domElement.style.height = "100%";
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 5000);
  camera.position.set(2.4, 1.6, 3.2);

  const hemi = new THREE.HemisphereLight(0xffffff, 0x3c4248, 0.9);
  const ambient = new THREE.AmbientLight(0xffffff, 0.3);
  const key = new THREE.DirectionalLight(0xffffff, 1.9);
  key.position.set(3, 5, 4);
  const fill = new THREE.DirectionalLight(0xffffff, 0.45);
  fill.position.set(-4, 2, -3);
  scene.add(hemi, ambient, key, fill);

  const grid = new THREE.GridHelper(GRID_BASE_SIZE, 20, 0x8f98a3, 0x646c75);
  grid.material.transparent = true;
  grid.material.opacity = 0.5;
  grid.material.depthWrite = false;
  scene.add(grid);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.screenSpacePanning = true;
  /* 自动环绕速度按「秒/圈」折算（时间基 update(delta)，与刷新率无关）。 */
  controls.autoRotateSpeed = 60 / MODEL_ORBIT_PERIOD_SECONDS;
  controls.addEventListener("change", () => {
    needsRender = true;
    options.onCameraChange?.(cameraState());
  });

  let root = null;
  let needsRender = true;
  let disposed = false;
  let raf = 0;
  /** 自动环绕开：相机绕 controls.target 慢速公转（拖动时 OrbitControls 自动暂停）。 */
  let autoRotate = false;
  /** 上一帧时间戳（ms）：时间基环绕用，不依赖已废弃的 THREE.Clock。 */
  let lastFrameMs = 0;

  function cameraState() {
    return {
      position: camera.position.toArray(),
      target: controls.target.toArray()
    };
  }

  function applyCameraState(state) {
    if (!state || !Array.isArray(state.position) || !Array.isArray(state.target)) return false;
    camera.position.fromArray(state.position);
    controls.target.fromArray(state.target);
    controls.update();
    needsRender = true;
    return true;
  }

  /** 按包围盒构图：相机落在球外、网格贴到模型底面。 */
  function frameObject(object) {
    const box = new THREE.Box3().setFromObject(object);
    if (box.isEmpty()) return null;
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const radius = Math.max(sphere.radius, 0.001);
    const distance = (radius / Math.sin((camera.fov * Math.PI) / 360)) * 1.25;
    const direction = new THREE.Vector3(1, 0.62, 1).normalize();
    camera.position.copy(sphere.center).addScaledVector(direction, distance);
    camera.near = Math.max(radius / 100, 0.0001);
    camera.far = Math.max(radius * 200, distance * 20, 10);
    camera.updateProjectionMatrix();
    controls.target.copy(sphere.center);
    controls.minDistance = radius * 0.05;
    controls.maxDistance = Math.max(radius * 60, distance * 8);
    controls.update();

    const span = Math.max(box.max.x - box.min.x, box.max.z - box.min.z, radius * 2, 0.001);
    const size = span * 2.2;
    grid.scale.setScalar(size / GRID_BASE_SIZE);
    grid.position.set(sphere.center.x, box.min.y - radius * 0.002, sphere.center.z);
    needsRender = true;
    return { box, sphere, radius };
  }

  function attach(object, { restoreCamera } = {}) {
    detach();
    root = object;
    scene.add(root);
    const framed = frameObject(root);
    if (restoreCamera && applyCameraState(restoreCamera)) {
      /* 恢复上次视角；网格位置仍按当前包围盒对齐。 */
    }
    return framed;
  }

  function detach() {
    if (!root) return;
    scene.remove(root);
    disposeObject(root);
    root = null;
    needsRender = true;
  }

  function resetView() {
    if (!root) return;
    frameObject(root);
  }

  function setWireframe(on) {
    if (!root) return;
    setObjectWireframe(root, on === true);
    needsRender = true;
  }

  function setGridVisible(on) {
    grid.visible = on !== false;
    needsRender = true;
  }

  /** 自动环绕开关（相机绕模型中心慢速公转；关闭后停在当前方位）。 */
  function setAutoRotate(on) {
    autoRotate = on === true;
    controls.autoRotate = autoRotate;
    needsRender = true;
  }

  function resize() {
    const width = Math.max(container.clientWidth, 1);
    const height = Math.max(container.clientHeight, 1);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    needsRender = true;
  }

  const observer = typeof ResizeObserver === "function" ? new ResizeObserver(resize) : null;
  observer?.observe(container);
  resize();

  function loop(timestamp) {
    if (disposed) return;
    raf = requestAnimationFrame(loop);
    /* 时间基 delta：rAF 时间戳（ms）差分；单帧上限由 orbitDeltaSeconds 夹住，
       刷新率高低不影响环绕转速（标签页唤醒也不会跳变）。 */
    const now = typeof timestamp === "number"
      ? timestamp
      : typeof performance !== "undefined" ? performance.now() : Date.now();
    const delta = lastFrameMs === 0 ? 0 : (now - lastFrameMs) / 1000;
    lastFrameMs = now;
    const moved = controls.update(orbitDeltaSeconds(autoRotate, delta));
    if (!moved && !needsRender) return;
    needsRender = false;
    renderer.render(scene, camera);
  }
  raf = requestAnimationFrame(loop);

  function dispose() {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(raf);
    observer?.disconnect();
    detach();
    controls.dispose();
    grid.geometry.dispose();
    grid.material.dispose();
    renderer.dispose();
    renderer.forceContextLoss?.();
    if (renderer.domElement.parentNode === container) container.removeChild(renderer.domElement);
  }

  return {
    renderer,
    scene,
    camera,
    controls,
    grid,
    attach,
    detach,
    resetView,
    setWireframe,
    setGridVisible,
    setAutoRotate,
    resize,
    dispose,
    cameraState,
    applyCameraState
  };
}

/* ------------------------------------------------------------------ *
 * 场景清理与开关
 * ------------------------------------------------------------------ */

/** 卸载时释放整棵对象的 GPU 资源（geometry / material / texture）。 */
export function disposeObject(root) {
  const geometries = new Set();
  const materials = new Set();
  const textures = new Set();
  root.traverse((node) => {
    if (node.geometry) geometries.add(node.geometry);
    const material = node.material;
    const list = Array.isArray(material) ? material : material ? [material] : [];
    for (const entry of list) materials.add(entry);
  });
  for (const material of materials) {
    for (const value of Object.values(material)) {
      if (value && value.isTexture) textures.add(value);
    }
    material.dispose?.();
  }
  for (const texture of textures) texture.dispose?.();
  for (const geometry of geometries) geometry.dispose?.();
}

/** 线框开关：只对带 wireframe 属性的材质生效（点/线材质跳过）。 */
export function setObjectWireframe(root, on) {
  root.traverse((node) => {
    const material = node.material;
    const list = Array.isArray(material) ? material : material ? [material] : [];
    for (const entry of list) {
      if ("wireframe" in entry) entry.wireframe = on;
    }
  });
}

/** 便捷导出：观察者/测试用的默认材质色（不受主题影响的表面色）。 */
export const MODEL_FALLBACK_MATERIAL_COLOR = FALLBACK_MATERIAL_COLOR;

/** 便捷导出：避免调用方重复从 three 取常量。 */
export { THREE };
