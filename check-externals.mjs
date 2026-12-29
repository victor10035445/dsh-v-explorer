/**
 * check-externals.mjs — 构建期 externals 漂移检查（0.4.0-rc.1 模块表适配，规格 platform-compat）。
 *
 * 对 bundle 产物的全部裸 require 说明符与 package.json 的 dsh.client 声明做
 * 双向交叉校验（运行时对应物：dsh-client-modules 的 makeRequire 三级解析与
 * arriveGraphRow 的 inject 到达）：
 *
 *   R1 · require 覆盖 —— 说明符 ∈ seed 允许表 → 放行；其余 @deepseek-ai/* 按
 *        stripClientSuffix 剥掉 /client 后必须被 dsh.client.inject / external
 *        覆盖（到达保证）；其它裸说明符（相对路径、漏打包的第三方裸名）→ 失败。
 *   R2 · 声明落点 —— 每条 inject/external 声明必须是裸包名（带子路径的条目永远
 *        匹配不上以裸包名为键的启动图，属静默死声明），且 ∈ seed 允许表，或其
 *        包目录在包解析路径中可找到且声明了 dsh.client（platform "web" +
 *        exports["./client"]）。
 *   R3 · 无法定位安装 —— 包解析路径全空时报「无法定位 DSH 安装」，不误报漂移。
 *   R4 · 本包打包内依赖 —— 本包（package.json name === "dsh-v-explorer"）的
 *        bundle 里 three 必须**内联**（不能出现裸 require("three")），且产物带
 *        three 的运行期标记（`isWebGLRenderer`）——DSH 升级/构建改动若把 three
 *        推回 external 或悄悄剔除，这里会响；fixture 用其它包名跑不受影响。
 *
 * 用法：node check-externals.mjs [待检文件=lib/client.js] [package.json 路径]
 *       （第二参数供 fixture 验证使用；默认取本包根的 package.json）
 *
 * 退出码：0 通过；1 漂移失败（R1/R2/R4）；2 环境不可用（文件缺失 / R3）。
 *
 * seed 允许表再推导方法（DSH 升级后务必刷新；0.4.0-rc.1 实测，2026-12-29）：
 *  1. 安装树锚点：Desktop 0.4.0-rc.1 取
 *       <安装目录>/resources/app.asar/dsh/node_modules/@deepseek-ai/
 *     （CLI/npm 安装取对应 @deepseek-ai 目录）。app.asar 用 Electron 自带 Node 读取：
 *       ELECTRON_RUN_AS_NODE=1 "<安装目录>/DeepSeek Harness.exe" <script.js>
 *     ——GUI 子系统进程直接管道取不到 stdout，用 Start-Process -Wait
 *     -RedirectStandardOutput 落盘再读；脚本内 fs 可原生读 asar 内路径。
 *  2. 前端 dist 与静态种子：`@deepseek-ai/dsh-web-frontend/dist/assets/index-*.js`
 *     （`@deepseek-ai/dsh-host-frontend-static` 是宿主侧 SPA dist 服务器：dsh-web-app 把
 *     distIndex 解析为 dsh-web-frontend/dist/index.html 后传入，该包本身不含 dist 资产）。
 *     搜 `staticModules`，取 create 调用旁的字面量函数实参（0.4.0-rc.1 形如
 *     `staticModules: aw()`），再找 `function aw(){...}` 的字面量返回表——该版实测 `aw()` 仅返回
 *     `@deepseek-ai/cordis` / `zod` / `@deepseek-ai/dsh-client-store` 三项静态种子。
 *  3. 动态种子并集：react 族 4 项（react、react/jsx-runtime、react-dom、react-dom/client）与
 *     `@tanstack/react-virtual` 由 `@deepseek-ai/dsh-client-ui-react`（immediately 动态插件）
 *     bundle 的 `provides` 表提供；三个 ui 包（ui-slots / ui-primitives / ui-dockkit）同为
 *     immediately 动态插件（0.2.3-alpha.2 起），模块 id = 包名（裸名与 `<包名>/client` 经
 *     stripClientSuffix 归一化到同一 id）。
 *  4. 0.4.0-rc.1 实测核对（2026-12-29）：dist `index-BhM5BQUM.js` 的 `staticModules: aw()`
 *     静态 3 项 + `dsh-client-ui-react/lib/client.js` 的 `provides` 5 项 + 三个 ui 包
 *     `dsh.client.immediately: true` 的动态种子 3 项。并集与 0.3.0-rc.2 的 SEED_WORDS 11 项完全一致
 *     （零差异：静态种子 3 + provides 5 + 动态 ui 包 3）。
 *  ≤0.2.x 历史参考（旧 npm 全局安装布局）：在
 *   %APPDATA%\npm\node_modules\@deepseek-ai\dsh\node_modules\@deepseek-ai\
 *     dsh-web-frontend\dist\assets\*.js
 *   中搜 `staticModules`（0.2.1-rc.5 实测：0.1.5-rc.2 表 + `zod` + `@tanstack/react-virtual`，
 *   前端 dist `staticModules: OZ()` 字面量表，2026-11-02 核实）。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PKG_ROOT = resolve(dirname(fileURLToPath(import.meta.url)));
const TARGET_FILE = process.argv[2] ?? join(PKG_ROOT, "lib", "client.js");
const PKG_JSON = process.argv[3] ?? join(PKG_ROOT, "package.json");

/** 本包名（R4 只对本包产物生效）。 */
const OWN_PACKAGE = "dsh-v-explorer";

/** 必须打包内联的依赖：裸 require 出现即漂移；marker 缺失说明产物没带上它。 */
const BUNDLED_ONLY = [{ name: "three", marker: "isWebGLRenderer" }];

/**
 * 平台 seed word 允许表（0.4.0-rc.1 实测复核一致，2026-12-29；来源与再推导方法见文件头注释）。
 *  - 静态种子（前端 dist `staticModules: rw()` 字面量）：@deepseek-ai/cordis / zod /
 *    @deepseek-ai/dsh-client-store。
 *  - `@deepseek-ai/dsh-client-ui-react`（immediately 动态插件）`provides`：react 族 4 项 +
 *    @tanstack/react-virtual。
 *  - 三个 ui 包（0.2.3-alpha.2 起 `immediately` 动态插件包，不再静态链接；官方浏览器兼容
 *    承诺：裸包名 require 与 require("<包名>/client") 同导出，单元测试 + 浏览器 e2e 守护）：
 *    ui-slots / ui-primitives / ui-dockkit。若官方收缩该承诺（指南明言 `/client` 实体
 *    "逐步缩减"），前瞻升级路径是把 bundle require 与 `dsh.client` 声明一起切到
 *    `<包名>/client`（stripClientSuffix 归一化到同一模块 id）。
 */
const SEED_WORDS = new Set([
  // 0.4.0-rc.1 核对：dsh-client-ui-react/lib/client.js 的 provides 表（5 项）。
  "react",
  "react/jsx-runtime",
  "react-dom",
  "react-dom/client",
  "@tanstack/react-virtual",
  // 0.4.0-rc.1 核对：dsh-web-frontend/dist/assets/index-BhM5BQUM.js 的 staticModules: aw()（3 项）。
  "@deepseek-ai/cordis",
  "zod",
  "@deepseek-ai/dsh-client-store",
  // 0.4.0-rc.1 核对：三个 ui 包均为 dsh.client.immediately: true 的动态插件包（裸名与 /client 双说明符同导出）。
  "@deepseek-ai/dsh-client-ui-slots",
  "@deepseek-ai/dsh-client-ui-primitives",
  "@deepseek-ai/dsh-client-ui-dockkit"
]);

/** 与平台 dsh-client-modules 同款：/client 子路径别名到裸包名。 */
const stripClientSuffix = (spec) => (spec.endsWith("/client") ? spec.slice(0, -7) : spec);

/** 平台同款裸包名形态（scoped 恰两段；非 scoped 无 /）。 */
function exactPackageSpecifier(name) {
  if (name.startsWith("@")) {
    const parts = name.split("/");
    return parts.length === 2 && parts.every(Boolean) ? name : undefined;
  }
  return name.length > 0 && !name.includes("/") ? name : undefined;
}

/** 包解析路径：DSH_DIR → 全局 npm 下的 @deepseek-ai/dsh → DSH_EXTRA_PKG_DIRS。 */
function packageResolutionDirs() {
  const dirs = [];
  if (process.env.DSH_DIR) dirs.push(join(process.env.DSH_DIR, "node_modules"));
  const appData = process.env.APPDATA;
  if (appData) dirs.push(join(appData, "npm", "node_modules", "@deepseek-ai", "dsh", "node_modules"));
  for (const extra of (process.env.DSH_EXTRA_PKG_DIRS ?? "").split(";")) {
    if (extra.trim()) dirs.push(resolve(extra.trim()));
  }
  return dirs;
}

/** 读 dsh.client 声明；缺失/畸形返回 null（缺 dsh.client 的包不配作为到达落点）。 */
function readDshClient(pkgPath) {
  if (!existsSync(pkgPath)) return null;
  let pkg;
  try {
    pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  } catch {
    return null;
  }
  const client = pkg?.dsh?.client;
  if (client === null || typeof client !== "object") return null;
  const exportsMap = pkg?.exports;
  const clientExport = exportsMap === null || typeof exportsMap !== "object" ? undefined : exportsMap["./client"];
  const clientExportStr = typeof clientExport === "string" ? clientExport : clientExport && typeof clientExport === "object" ? clientExport.default : undefined;
  return {
    platform: typeof client.platform === "string" ? client.platform : undefined,
    inject: Array.isArray(client.inject) ? client.inject : [],
    external: Array.isArray(client.external) ? client.external : [],
    hasClientExport: typeof clientExportStr === "string"
  };
}

const fail = (errors, message) => errors.push(`check-externals: ${message}`);
const missed = (kind, name, reason) =>
  `${kind}("${name}") missed the module table — ${reason}`;

// ── 环境与输入 ────────────────────────────────────────────────────────────
const errors = [];
if (!existsSync(TARGET_FILE)) {
  console.error(`check-externals: 待检文件不存在：${TARGET_FILE}（先 pnpm build）`);
  process.exit(2);
}
const code = readFileSync(TARGET_FILE, "utf8");
const pkg = JSON.parse(readFileSync(PKG_JSON, "utf8"));
const decl = pkg?.dsh?.client;
const inject = decl && Array.isArray(decl.inject) ? decl.inject : [];
const external = decl && Array.isArray(decl.external) ? decl.external : [];
const declared = new Set([...inject, ...external].map(stripClientSuffix));

// ── R1：require 覆盖 ─────────────────────────────────────────────────────
const specs = [...code.matchAll(/require\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1]);
const bareSpecs = [...new Set(specs)].filter((s) => !s.startsWith(".") && !s.startsWith("node:"));
const unresolvedRequires = [];
for (const spec of bareSpecs) {
  if (SEED_WORDS.has(spec)) continue;
  if (spec.startsWith("@deepseek-ai/")) {
    if (declared.has(stripClientSuffix(spec))) continue;
    unresolvedRequires.push(spec);
    fail(
      errors,
      missed(
        "require",
        spec,
        "非 seed 平台依赖，且未被 dsh.client.inject/external 覆盖（build-time externals drift，或缺少到达声明）"
      )
    );
    continue;
  }
  fail(
    errors,
    missed("require", spec, "bundle 产物不应出现裸第三方/相对说明符（应打包进产物或使用平台模块）")
  );
}

// ── R2：声明落点 ─────────────────────────────────────────────────────────
const resolvableDirs = packageResolutionDirs();
const needResolution = [];
for (const name of new Set([...inject, ...external])) {
  if (exactPackageSpecifier(name) === undefined) {
    fail(
      errors,
      missed(
        "inject",
        name,
        "声明必须是裸包名（exactPackageSpecifier 形态）——带子路径的条目永远匹配不上启动图，属静默死声明"
      )
    );
    continue;
  }
  if (SEED_WORDS.has(name)) continue;
  needResolution.push(name);
}

for (const name of needResolution) {
  let landing = null;
  for (const base of resolvableDirs) {
    const pkgPath = join(base, name, "package.json");
    const meta = readDshClient(pkgPath);
    if (meta === null) continue;
    if (meta.platform !== "web" || !meta.hasClientExport) {
      fail(
        errors,
        missed(
          "inject",
          name,
          `落点 ${pkgPath} 存在但缺少可用 client 半部（dsh.client.platform==="web" 且 exports["./client"]）`
        )
      );
      landing = "invalid";
      break;
    }
    landing = "ok";
    break;
  }
  if (landing === null) {
    if (resolvableDirs.length === 0) {
      console.error(
        "check-externals: 无法定位 DSH 安装（设 DSH_DIR 指向 @deepseek-ai/dsh 包根，或用 DSH_EXTRA_PKG_DIRS 提供附加 node_modules 目录）——不据此判定漂移"
      );
      process.exit(2);
    }
    fail(
      errors,
      missed("inject", name, "声明指向的包在包解析路径中不存在（悬空声明——运行时会被启动图静默跳过）")
    );
  }
}

// ── R4：本包打包内依赖（three 必须内联） ──────────────────────────────────
if (pkg?.name === OWN_PACKAGE) {
  for (const { name, marker } of BUNDLED_ONLY) {
    const specifier = `${name}(?:/[^"']*)?`;
    if (new RegExp(`require\\(\\s*["']${specifier}["']\\s*\\)`).test(code)) {
      fail(
        errors,
        missed("require", name, "必须打包进 bundle（build.mjs external 漂移会把裸 require 留在产物里）")
      );
      continue;
    }
    if (!code.includes(marker)) {
      fail(errors, missed("bundle", name, `产物缺少 three 运行期标记 "${marker}"——依赖被剔除或构建产物不完整`));
    }
  }
}

// ── 结果 ─────────────────────────────────────────────────────────────────
if (errors.length > 0) {
  console.error(`check-externals: ${errors.length} 处漂移（${TARGET_FILE}）：`);
  for (const message of errors) console.error(`  - ${message}`);
  process.exit(1);
}
const seedHits = bareSpecs.filter((s) => SEED_WORDS.has(s));
const covered = bareSpecs.filter((s) => !SEED_WORDS.has(s));
console.log(
  `check-externals: OK — ${bareSpecs.length} 个裸说明符（seed ${seedHits.length}：${seedHits.join(", ") || "无"}；声明覆盖 ${covered.length}：${covered.join(", ") || "无"}）；声明 ${inject.length + external.length} 条全部可落地`
);
