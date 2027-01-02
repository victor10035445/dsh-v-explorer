# dsh-v-explorer · V 文件探索器

**简体中文** | [English](README.en.md)

DeepSeek Harness Web 的**官方右侧栏扩展插件**：files 页型让位官方实现（搜索、导航栏、多分栏、自动刷新全归官方），插件以官方共享右键菜单贡献增强文件树动作；保留书签页型、行区间引用摘录、3D 模型预览渲染器与会话内模型快捷入口。纯增量——卸载/禁用即完全回到官方行为。**最低 DSH 版本：0.4.0-rc.1**（自 0.4.0-rc.1 起不再支持 0.3.x——workspaceFiles RPC 已迁移为 WorkspaceLocation 形态、Cordis 关联服务键改为冒号形态；仍在使用 0.3.x 宿主的用户请安装历史 release tag `v0.6.0`，对应 0.3.0-rc.2 兼容版本）。

## 功能

- **files tab（让位官方 + 右键增强）**：树身由官方 `@deepseek-ai/dsh-client-ui-sidebar-files` 提供——工作区搜索、每分栏目录导航栏、懒加载、变更刷新、点条目显示开关、目录链接移交全部为官方行为，插件不再接管树身、不再显示已收藏 ★ 角标。插件经官方 `ctx.contextMenus` 贡献右键动作（官方树行与书签行共享生效）：文件行——打开所在目录（经官方 `desktopFiles` reveal，在文件管理器中定位并选中）/ 复制路径 / 加入或移除书签 / `.html`·`.htm`·`.xhtml` 按系统文件关联打开（默认浏览器通常处理 HTML，用户自定义关联生效）/ `.bat`·`.cmd` 启动（独立控制台窗口、工作目录为脚本所在目录，等价资源管理器双击；仅 Windows 宿主）；目录行——打开所在目录（官方 reveal 在父目录中选中该目录）/ 复制路径 / **插入到会话**（文件夹 mention，`@rel/`，含空格路径 `@"my dir/"`，官方缺失补位）/ 加入或移除书签。打开类动作经官方 `desktopFiles` Remote 承载，`desktopFiles.canOpen()` 为 false（远程宿主/无原生适配器）时这两条动作自动隐藏，失败走官方菜单 `failureLabel` 提示；插件自建 `/open`、`/open-browser` 宿主路由已退役。纯文件「插入到会话」已退役，由官方共享菜单「添加到对话」承载；隐藏段（`.` 开头）由官方默认隐藏并可切换显示，隐藏段不提供书签条目（与宿主 400 规则一致）
- **bookmarks tab**（新增页型）：会话作用域书签列表，每个书签是子树虚拟根（懒加载、展开状态独立）；失效书签保留并删除线标记；与官方 files 树共享同一书签仓库（官方树行经共享菜单 toggle，书签行经 `useContextMenu`/`getTriggerProps` 接入同一官方菜单，极简自绘菜单仅作 `provideRoot` 不可达降级）；持久化 `<cwd>/.dsh-v-explorer/bookmarks.json`（上限 100、幂等去重），多标签页经 SSE 实时同步；书签子树随变更流同步（展开层静默重拉 + absent 即时摘除）
- **变更流自动刷新（书签专用）**：按目录 watch 的 WorkspaceLocation 形态自建托管流并聚合「根流 + 展开目录流」（0.4.0-rc.1 宿主目录 watch 只观察直接子项），500ms 去抖静默重拉书签已展开目录（官方 files 树自带刷新，不参与该节奏）；absent 即时摘除、可见性 / focus 兜底；目录读取由官方 workspaceFiles Remote 承担
- **首次进入自动展开 + 让位持久化**：对**无持久化痕迹**的会话（新会话，或从未开过侧栏的旧会话）**播种一次**——展开官方右侧栏并常开 files + bookmarks 两页（最常用页型随展开就位，files 保持前台）；此后该会话的收起/展开/关页/布局/刷新还原完全交给官方 0.2.1 的每会话持久化，插件不再触碰。播种对挂载时序健壮（低频轮询 + 失败补齐，仅存续期运行）。**行为差异（规格化意图，非缺陷）**：手动收起后刷新/切回**不会**再被插件重开（0.1.5 时代会重开）；**默认宽度**落定契约最小 300px（官方首开播种视口 45% 过宽，经官方同路写入口预置，会话内拖拽宽度照常被尊重）
- **「引用」摘录**：`引用<路径>#起-止` 语法把文件区间索引进提示词；`agent/pre-step` 捕获即定格，失败只降级不失败整轮；会话框选发送，composer chip 条实时管理（经官方 input facade 读写草稿）
- **预览渲染器**：Markdown Reader Pro 主题与 JSON 美化，供官方预览渲染
- **3D 模型预览渲染器**：`.glb` `.gltf` `.obj` `.stl` `.ply` 在文件栏/书签点击即以交互 3D 视图打开（three.js，`loading:'renderer'` 自管加载）；轨道交互（旋转/缩放/平移）+ 预览工具栏（重置视角 / 自动环绕 / 线框 / 网格地面）；打开即有相机绕模型慢速环绕（60 秒/圈，时间基与刷新率无关，拖动时暂停、松手继续，工具栏可随时关闭）；分窗读取带进度、tab 关闭即取消，默认 200MB 上限可在超限提示里一键提高（本机 localStorage）；`.gltf` 外部 `.bin`/贴图按相对路径经 Host 解析并声明为资源依赖，缺贴图降级为灰模并注明，缺缓冲进统一错误态；DRACO / meshopt / KTX2 压缩模型给明确不支持提示；`glb/stl/ply` 不提供纯文本回退，`gltf/obj` 可经「查看方式」切回官方文本渲染器；tab 关闭即释放 renderer/geometry/material/texture
- **会话内模型快捷入口**：本轮出现模型文件时，Turn 尾部自动多一条模型条（模型图标 + 文件名 + 「3D 预览」，最多 8 条，超出折叠为「+N」）；官方交付卡片上的模型文件多一个「3D 预览」动作；点击统一经官方 `sidebarRight.openResource` 直达 3D 预览页。模型来源 = 本轮 write/edit 产出 + `present` 交付 + closing 消息里写出的模型路径（防御性读取，路径存在性由预览页错误态承接）；非模型文件零注入；`sidebarRight` face 缺失或打开抛错时回退复制文件路径 + 轻量提示
- **会话图片路径兼容**：会话流 Markdown 内嵌图片若在 Windows 上出现「斜杠+盘符」杂交路径（如 `/C:/project/...`），插件在图片挂载时把 `api/file` 的 `path` 参数归一化为 `C:/project/...` 并重载；保留 `load` 等其余查询参数、丢弃 `v`（由宿主 302 补当前版本号），远端协议图、正常盘符、相对路径、POSIX 与 UNC 路径一律零改动；已改写节点幂等跳过，随插件生命周期断开并清理标记

## 安装

```sh
dsh plugin --profile web add "github:victor10035445/dsh-v-explorer"        # 直装（推荐）
dsh plugin --profile web add "github:victor10035445/dsh-v-explorer#<sha>"  # 锁定版本
```

本地开发：

```sh
git clone https://github.com/victor10035445/dsh-v-explorer.git
dsh plugin --profile web add "link:<克隆路径>"
```

装完**重启 `dsh web`**，刷新页面生效。已装环境也可在 `~/.dsh/profiles/web/cordis.patch.yml` 加 `- insert: [{id: dsh-v-explorer, name: dsh-v-explorer}]` 热重载（`patchReload: live`）。

> **版本门禁**：`package.json` 声明 `engines.dsh: ^0.4.0-rc.1`，在低于 0.4.0-rc.1 的宿主（含 0.3.x）上会被拒载（响亮报错）。请升级 DSH，或回退到历史 release tag（例如 `v0.6.0`，对应 0.3.0-rc.2 兼容版本）。

## 从源码构建

```sh
pnpm install
pnpm build        # esbuild: src/client.jsx → lib/client.js
pnpm check        # 语法检查 + externals 漂移检查（check-externals.mjs）
```

构建产物 `lib/client.js` 以 `window.__ModuleLoader__.load({ id, factory, meta })` 注册；`meta.stylesheets` 携带两份构建期生成的样式（`reader-theme.css`：`src/markdown-reader-pro.css` 经 `src/reader-css.transform.mjs` 作用域变换；`explorer.css`：`src/explorer.css`），由 DSH Modules/renderer 通道安装与卸载，插件运行时不手插 `<style>`。`engines.dsh: ^0.4.0-rc.1` 与 meta 形态绑定：meta bundle 在旧宿主上会「能加载但无样式」，故由版本门禁拒载。

seed 表再推导（`check-externals.mjs` 头注释有完整步骤）：以 0.4.0-rc.1 安装树为锚（Desktop 为 `resources/app.asar/dsh/node_modules/@deepseek-ai`），在 `@deepseek-ai/dsh-web-frontend/dist/assets/index-*.js` 搜 `staticModules` 字面量表（`@deepseek-ai/dsh-host-frontend-static` 只是宿主侧 SPA dist 服务器，不含 dist 资产），再并入 `@deepseek-ai/dsh-client-ui-react` 的 `provides`（react 族 + `@tanstack/react-virtual`）与三个 immediately 动态 ui 包（ui-slots / ui-primitives / ui-dockkit，裸名与 `/client` 同导出）。≤0.2.x 的 npm 全局 `dsh-web-frontend/dist` 路径仅为历史参考。

## 架构

| 模块 | 内容 |
|---|---|
| 宿主 `lib/index.js` | `/api/dsh-v-explorer/*` 保留路由（launch / snapshot / bookmarks / events）+ `agent/pre-step` 摘录捕获；路径安全：词法 + realpath 双重包含校验，越界一律 403 |
| 客户端 `src/` | 官方共享菜单贡献（file / directory 两类目标，`context-menu-actions.mjs` + `menu-icons.jsx`）+ bookmarks 页型 + 书签专用变更流枢纽 + 引用摘录 + 预览渲染器；files 页型完全让位官方 |
| 3D 预览 `src/model-*.mjs`·`model-preview.jsx` | three.js 集成层（视口/灯光/网格/自适应取景/解析分派/外部依赖/卸载 dispose）+ 纯逻辑（扩展名、上限决策、地址与相对路径安全、GLB 压缩探测）+ tab 级视图态总线（渲染器体 ↔ 工具栏）；three 打包进 bundle（**非** external，`check-externals` R4 守护） |
| 会话内入口 `src/model-preview-chat.*` | `conversation.chat.turnTail` 模型条 + `deliverables.file.actions` 卡片动作；纯逻辑（交付坐标反查/路径归一化去重/上限折叠/正文路径提取）与渲染分离，node 可测 |
| 会话图片路径兼容 `src/image-path-compat.*` | `api/file` 媒体 URL 的「斜杠+盘符」归一化（纯逻辑 node 可测）+ document 级 MutationObserver/rAF 注入（挂载改写、幂等标记、生命周期清理） |
| `check-externals.mjs` | 构建期 externals 漂移检查：bundle 的全部裸 require 必须命中平台模块表（seed word 或已声明，表基线 0.4.0-rc.1，再推导法见头注释），`dsh.client` 声明不得悬空；R4 额外要求本包把 three 内联并带运行期标记 |
| `build.mjs` | esbuild 打包成 factory 形式；bundle `meta.stylesheets` 携带两份构建期生成的样式（reader 主题 + explorer 页型体）；react 等 seed 依赖 external |

## 3D 预览

- 格式：`.glb` `.gltf` `.obj` `.stl` `.ply`；`glb`/`stl`/`ply` 声明为二进制后缀（无纯文本回退），`gltf`/`obj` 可在「查看方式」里切回官方文本渲染器
- 字节通道：官方 `workspaceFiles` Remote 的 `stat` + **分窗 `readBytes`**（默认 2MiB/窗；宿主单窗上限更小时按错误详情自动缩窗重试），带进度与取消；revision 递增（重载/文件变更）自动重来
- 上限：默认 200MB，超限错误条可一键提到 500MB / 1GB；偏好存本机 localStorage（`dsh-v-explorer:model-size-limit`）
- `.gltf` 外部依赖：相对 `.bin`/贴图经 `readBytes(baseFile)` 读取并 `addResource` 声明（热重载联动）；贴图缺失用 1x1 中性灰占位并列出缺失名，`.bin` 缺失进统一错误态
- 压缩模型：DRACO / meshopt / KTX2 给「当前版本不支持」的明确提示（不引入 wasm 解码器）
- 预览动效：打开即自动环绕（相机绕模型中心 60 秒/圈，时间基与刷新率无关）；工具栏「自动环绕」可随时停止/恢复，拖动时自动暂停、松手继续；切走再切回保持该开关，重载后回默认（开启）
- 内存：tab 关闭/切换渲染器即取消加载并 dispose renderer / scene / geometry / material / texture，重开走完整加载流水线

手动验收清单（解析、上限决策、缺依赖、DRACO 已由 `tests/model-*-smoke.mjs` 覆盖；下列需人眼在真机确认）：

1. 文件树点 `tests/fixtures/models/cube.glb` → 3D 视图 + 网格地面；拖拽旋转 / 滚轮缩放 / 平移正常
2. 依次打开 `cube.gltf`、`cube.obj`、`cube.stl`、`cube.ply`、`toy.gltf`（贴图可见）
3. `missing-texture.gltf` → 灰模 + 底部缺失 `textures/nope.png`；`draco.gltf` → DRACO 不支持提示；`corrupt.obj` → 统一错误态
4. 工具栏：重置视角 / 自动环绕 / 线框 / 网格开关；自动环绕开启时相机匀速慢速环绕、拖拽暂停、松手继续；切走再切回状态保留，重载后回默认（线框关、网格开、环绕开）
5. `node tests/make-model-fixtures.mjs --large .dsh-v-explorer/model-fixtures` 生成大样本：80MB 看进度并可随 tab 关闭取消；350MB 触发超限提示，把上限提到 500MB 后正常打开
6. 同一模型开关 tab 十次，任务管理器/性能面板观察内存不回涨；宿主深浅色切换时视口背景与工具栏配色跟随
7. 让一轮对话产出模型（`write` 写一个小 `.obj`/`.gltf`，或 `present tests/fixtures/models/cube.glb`）→ Turn 尾部出现模型条；点「3D 预览」右栏直接是 3D 视图
8. 同一轮 `present` 一个 `.md` 和一个 `.glb` → glb 卡片动作区有「3D 预览」，md 卡片没有
9. 一轮产出 10 个模型 → 模型条列前 8 个并显示「+2」折叠提示
10. 只产出代码/文档的轮 → 模型条不出现（零注入）；临时屏蔽 `sidebarRight` face 或让其 `openResource` 抛错时点「3D 预览」→ 复制文件路径 + 轻量提示；深浅色切换模型条与动作配色跟随

## 安全

- 保留路由（launch / snapshot / bookmarks / events）与摘录读取限定会话 cwd 内：词法 + realpath 双重校验，逃逸 403；10MB 上限 + 二进制检测
- 打开类动作经官方 `desktopFiles`：路径由 Host 文件系统映射校验，原生定位/关联打开由官方适配器执行；插件不再自建资源管理器或浏览器打开命令
- 数据目录 `.dsh-v-explorer/` 经项目 `.git/info/exclude` 对 git 完全隐身（幂等、失败静默、零工作区改动）
- SSE 只广播书签变更事件，不携带文件路径等会话信息

## 文件与校验

```
package.json / cordis.patch.yml   插件清单与 loader 插入条目
lib/                              宿主端 + 客户端 bundle + 共享模块（随仓库提交）
src/                              客户端源码（tab / 变更流 / 引用 / 渲染器等模块）
tests/                            可运行校验（Node，无浏览器）
```

```
pnpm check                           # 语法检查 + externals 漂移检查
node tests/check-externals-smoke.mjs # externals 检查器自验证
node tests/auto-open-smoke.mjs       # 侧栏自动展开冒烟
node tests/workspace-path-smoke.mjs  # 会话资源地址/路径工具冒烟
node tests/renderer-logic-smoke.mjs  # 预览渲染器逻辑冒烟
node tests/context-menu-actions-smoke.mjs # 共享菜单贡献：目标解析/条目过滤/文件夹 mention/toggle 翻转/降级
node tests/input-facade-smoke.mjs    # composer facade 形态与文件夹 mention 序列化
node tests/changes-hub-smoke.mjs     # 书签变更流聚合（根流 + 展开目录流）
node tests/changes-sync-smoke.mjs    # 变更流去抖 / absent 摘除编排
node tests/overlay-placement-smoke.mjs # 会话框选菜单视口内定位
node tests/css-transform-smoke.mjs   # 主题作用域变换冒烟
node tests/model-preview-smoke.mjs   # 3D 预览纯逻辑（常量/地址/路径安全/上限/分窗读取/GLB 压缩/视图态）
node tests/model-preview-chat-smoke.mjs # 会话内模型入口纯逻辑（守卫/过滤/归一化去重/上限折叠/坐标反查/深链降级）
node tests/image-path-compat-smoke.mjs # 会话图片路径兼容纯逻辑（实测形态/load 保留/v 丢弃/排除形态/幂等）
node tests/model-parse-smoke.mjs     # 3D 解析冒烟（glb/gltf+bin/obj/stl/ply/DRACO/损坏/空场景）
node tests/client-apply-smoke.mjs    # 打包 bundle 的装配路径冒烟（渲染器/槽位/工具栏/降级）
node tests/host-smoke.cjs            # 宿主端路由 + 摘录捕获 + SSE 冒烟
node tests/bookmarks-smoke.mjs       # 书签存储/API/SSE 冒烟
node tests/ref-shared-smoke.mjs      # 引用语法解析/切片冒烟
node tests/verify-install.cjs        # 安装发现校验（需 profile 已装本包）
```

## License

MIT。client bundle 打包的第三方代码（three.js，MIT）版权与许可见 [THIRD-PARTY.md](THIRD-PARTY.md)。
