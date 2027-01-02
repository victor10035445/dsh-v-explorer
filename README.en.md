# dsh-v-explorer · V Explorer

[简体中文](README.md) | **English**

An **official side-panel extension** for DeepSeek Harness Web: the files tab yields to the official implementation (search, navigators, multi-pane, auto-refresh are all official), while the plugin adds actions to the official shared context menu; it keeps the bookmarks tab, line-range reference excerpts, a 3D model preview renderer, and in-chat model shortcuts. Purely additive — disabling or uninstalling returns to stock official behaviour. **Minimum DSH version: 0.4.0-rc.1** (0.3.x is no longer supported as of 0.4.0-rc.1 — the workspaceFiles RPCs migrated to the WorkspaceLocation form and Cordis associated service keys moved to the colon form; users still on 0.3.x should install the historical release tag `v0.6.0`, the 0.3.0-rc.2-compatible release).

## Features

- **files tab (yields to the official tree + context-menu enhancements)**: the tree itself comes from the official `@deepseek-ai/dsh-client-ui-sidebar-files` — workspace search, per-pane directory nav, lazy loading, change refresh, click-to-show toggle, and directory-link handoff are all official; the plugin no longer takes over the tree and no longer shows a ★ bookmarked badge. Via the official `ctx.contextMenus`, the plugin contributes actions shared by official tree rows and bookmark rows: file rows — reveal in file manager (via official `desktopFiles` reveal, locating and selecting the file) / copy path / add or remove bookmark / open `.html`·`.htm`·`.xhtml` through the OS file association (the default browser typically handles HTML; user-customized associations apply) / run `.bat`·`.cmd` (own console window, cwd = script folder, same as double-clicking in Explorer; Windows hosts only); directory rows — reveal in file manager (official reveal selects the directory in its parent) / copy path / **insert into chat** (folder mention, `@rel/`, or `@"my dir/"` for paths with spaces — filling the gap the official menu lacks) / add or remove bookmark. Opening actions use the official `desktopFiles` Remote; when `desktopFiles.canOpen()` is false (remote host / no native adapter) both actions are hidden, and failures use the official menu `failureLabel` prompt. The plugin's self-built `/open` and `/open-browser` host routes are retired. Pure-file "insert into chat" is retired in favour of the official "Add to chat"; dot-prefixed hidden entries are hidden by default by the official tree with its own toggle and never offer bookmark actions (matching the host's 400 rule)
- **bookmarks tab** (new tab): session-scoped bookmark list, each bookmark a virtual subtree root (lazy loading, independent expansion); stale bookmarks kept with strikethrough; shares one repository with the official files tree (official tree rows toggle through the shared menu; bookmark rows wire the same official menu via `useContextMenu`/`getTriggerProps`, with a minimal self-drawn menu only as a `provideRoot` fallback); persisted at `<cwd>/.dsh-v-explorer/bookmarks.json` (limit 100, idempotent dedup), multi-tab sync via SSE; bookmark subtrees follow the change stream (silent re-pull of expanded levels + immediate absent pruning)
- **Change-feed auto refresh (bookmarks only)**: a managed stream on the directory-watch WorkspaceLocation form, aggregating the root stream plus expanded-directory streams (0.4.0-rc.1 directory watches observe direct children only), 500ms debounced silent re-pull of expanded bookmark directories (the official files tree has its own refresh and does not take part); immediate absent pruning, visibility/focus fallbacks; directory reads handled by the official workspaceFiles Remote
- **First-visit seeding, then yield to persistence**: for a session with **no persistence traces** (a new session, or an old one whose panel was never opened) the plugin seeds **once** — expands the official side panel and pins files + bookmarks open (the two most-used pages, files kept in front); from then on that session's collapse/expand/page-close/layout/reload restore belongs entirely to the official 0.2.1 per-session persistence, and the plugin never touches it again. Seeding is robust to mount timing (low-frequency polling with retry/repair, only while installed). **Behavioural difference (specified intent, not a bug)**: after a manual collapse, reloading or switching back **no longer** re-opens the panel (0.1.5 used to); **default width** settles at the 300px contract minimum (the official first-open seed of 45% viewport is too wide — seeded through the official write path, in-session drag widths still respected)
- **"Reference" excerpts**: `引用<path>#start-end` syntax indexes a file range into the prompt; frozen at send time (`agent/pre-step` capture, failures degrade without failing the turn); send from session selection, managed by the composer chip bar (drafts via the official input facade)
- **Preview renderers**: Markdown Reader Pro theme and JSON prettify, rendered inside the official preview
- **3D model preview renderer**: `.glb` `.gltf` `.obj` `.stl` `.ply` open as an interactive 3D view when clicked in the file tree or bookmarks (three.js, self-managed `loading:'renderer'`); orbit interaction (rotate/zoom/pan) plus preview-toolbar controls (reset view / auto-orbit / wireframe / grid floor); the view opens with a slow camera orbit around the model (60s per revolution, time-based so the refresh rate does not change the speed; it pauses while dragging and resumes, and the toolbar toggles it); windowed reads with progress and tab-close cancellation, a 200MB default cap raiseable from the too-large notice (stored in this browser); `.gltf` external `.bin`/textures resolved relative to the file through the Host and declared as resource dependencies, missing textures degrade to a gray model with a missing list, missing buffers enter the unified error state; DRACO / meshopt / KTX2 compressed models get an explicit unsupported notice; `glb/stl/ply` offer no plain-text fallback, `gltf/obj` can switch back to the official text renderer via the viewer menu; closing the tab disposes renderer/geometry/material/texture
- **In-chat model shortcuts**: when a turn produces model files, the turn tail gains a compact model bar (model icon + filename + "3D preview", at most 8 rows, extra rows folded into "+N"); official delivery cards for model files get an extra "3D preview" action; both open the 3D preview directly through the official `sidebarRight.openResource`. Sources: write/edit outputs, `present` deliveries, and model paths written in the closing message (defensive read; existence is answered by the preview page's error state). Non-model files get zero injection; when the `sidebarRight` face is missing or the open call throws, the plugin falls back to copying the file path with a light notice
- **In-chat image path compatibility**: when an inline image in the conversation Markdown has a Windows "slash + drive letter" hybrid path (for example `/C:/project/...`), the plugin normalizes the `path` parameter of `api/file` to `C:/project/...` and reloads it when the image mounts; other query parameters such as `load` are preserved and `v` is dropped (the host's 302 supplies the current version); remote-scheme images, normal drive paths, relative paths, POSIX and UNC paths are left untouched; already rewritten nodes are skipped idempotently, and the markers are removed when the plugin lifecycle disposes

## Install

```sh
dsh plugin --profile web add "github:victor10035445/dsh-v-explorer"        # direct install (recommended)
dsh plugin --profile web add "github:victor10035445/dsh-v-explorer#<sha>"  # pinned version
```

Local development:

```sh
git clone https://github.com/victor10035445/dsh-v-explorer.git
dsh plugin --profile web add "link:<clone path>"
```

**Restart `dsh web`** afterwards and refresh the page. For an installed environment, add `- insert: [{id: dsh-v-explorer, name: dsh-v-explorer}]` to `~/.dsh/profiles/web/cordis.patch.yml` to hot-reload (`patchReload: live`).

> **Version gate**: `package.json` declares `engines.dsh: ^0.4.0-rc.1`; hosts below 0.4.0-rc.1 (including 0.3.x) refuse to load the plugin (a loud failure). Upgrade DSH, or roll back to a historical release tag (for example `v0.6.0`, the 0.3.0-rc.2-compatible release).

## Build from source

```sh
pnpm install
pnpm build        # esbuild: src/client.jsx → lib/client.js
pnpm check        # syntax check + externals drift check (check-externals.mjs)
```

The built `lib/client.js` registers via `window.__ModuleLoader__.load({ id, factory, meta })`; `meta.stylesheets` carries two build-time stylesheets (`reader-theme.css`: `src/markdown-reader-pro.css` through the `src/reader-css.transform.mjs` scope transform; `explorer.css`: `src/explorer.css`), installed and disposed by the DSH Modules/renderer channel — the plugin no longer injects `<style>` at runtime. `engines.dsh: ^0.4.0-rc.1` is bound to the meta form: a meta bundle on an older host would "load but have no styles", so the version gate rejects it.

Seed table re-derivation (full steps in the `check-externals.mjs` header): anchor on the 0.4.0-rc.1 install tree (Desktop: `resources/app.asar/dsh/node_modules/@deepseek-ai`), search `@deepseek-ai/dsh-web-frontend/dist/assets/index-*.js` for the `staticModules` literal table (`@deepseek-ai/dsh-host-frontend-static` is only the host-side SPA dist server and carries no dist assets), then union the `provides` table of `@deepseek-ai/dsh-client-ui-react` (React family + `@tanstack/react-virtual`) and the three immediately dynamic ui packages (ui-slots / ui-primitives / ui-dockkit; bare name and `/client` resolve to the same exports). The ≤0.2.x npm-global `dsh-web-frontend/dist` path is historical reference only.

## Architecture

| Module | Content |
|---|---|
| Host `lib/index.js` | remaining `/api/dsh-v-explorer/*` routes (launch / snapshot / bookmarks / events) + `agent/pre-step` excerpt capture; path safety: lexical + realpath double containment, escapes are 403 |
| Client `src/` | official shared-menu contributions (file / directory targets, `context-menu-actions.mjs` + `menu-icons.jsx`) + bookmarks tab + bookmark-only change-feed hub + reference excerpts + preview renderers; the files tab fully yields to the official package |
| 3D preview `src/model-*.mjs`·`model-preview.jsx` | three.js integration (viewport / lights / grid / fit-to-box / parser dispatch / external deps / unmount disposal) + pure logic (extensions, size-limit decisions, address & relative-path safety, GLB compression detection) + a tab-scoped view-state bus (body ↔ toolbar); three is bundled (**not** external, guarded by `check-externals` R4) |
| In-chat entries `src/model-preview-chat.*` | `conversation.chat.turnTail` model bar + `deliverables.file.actions` card action; pure logic (presented-coordinate lookup / path normalization & dedup / cap & fold / prose path extraction) kept apart from rendering and node-testable |
| In-chat image path compat `src/image-path-compat.*` | "slash + drive" normalization for `api/file` media URLs (pure logic, node-testable) + document-level MutationObserver/rAF injection (rewrite on mount, idempotent marker, lifecycle cleanup) |
| `check-externals.mjs` | build-time externals drift check: every bare require in the bundle must resolve against the platform module table (seed word or declared, 0.4.0-rc.1 table baseline; derivation in the header), `dsh.client` declarations must not dangle; R4 additionally requires this package to inline three with its runtime marker |
| `build.mjs` | esbuild bundles into a factory; bundle `meta.stylesheets` carries the two build-time stylesheets (reader theme + explorer page chrome); react and other seed deps stay external |

## 3D preview

- Formats: `.glb` `.gltf` `.obj` `.stl` `.ply`; `glb`/`stl`/`ply` are declared binary suffixes (no plain-text fallback), `gltf`/`obj` can switch back to the official text renderer via the viewer menu
- Byte channel: the official `workspaceFiles` Remote — `stat` plus **windowed `readBytes`** (2MiB windows by default, automatically shrunk to the Host's per-window cap reported in a `workspace-file/too-large` failure), with progress and cancellation; a new revision (reload/file change) restarts the load
- Limit: 200MB by default; the too-large notice can raise it to 500MB / 1GB; the preference lives in this browser's localStorage (`dsh-v-explorer:model-size-limit`)
- `.gltf` external dependencies: relative `.bin`/textures are read through `readBytes(baseFile)` and declared via `addResource` (hot-reload linkage); missing textures use a 1x1 neutral gray placeholder plus a missing-name notice, missing buffers enter the unified error state
- Compressed models: DRACO / meshopt / KTX2 get an explicit unsupported notice (no wasm decoders bundled)
- Preview motion: the view opens with a slow auto-orbit (camera circles the model center once per 60s, time-based so the refresh rate does not change the speed); the toolbar "Auto-orbit" control stops/starts it, dragging pauses it and releasing resumes; the toggle survives tab switches and resets on reload (on)
- Memory: closing the tab or switching renderers cancels the load and disposes renderer / scene / geometry / material / texture; reopening runs the full load pipeline

Manual acceptance checklist (parsing, size decisions, missing dependencies and DRACO are covered by `tests/model-*-smoke.mjs`; the following needs a human on a real install):

1. Click `tests/fixtures/models/cube.glb` in the file tree → 3D view + grid; rotate/zoom/pan work
2. Open `cube.gltf`, `cube.obj`, `cube.stl`, `cube.ply`, `toy.gltf` (texture visible) in turn
3. `missing-texture.gltf` → gray model + missing `textures/nope.png` notice; `draco.gltf` → DRACO unsupported notice; `corrupt.obj` → unified error state
4. Toolbar: reset view / auto-orbit / wireframe / grid; with auto-orbit on the camera circles slowly and pauses while dragging; state survives tab switches and resets on reload (wireframe off, grid on, orbit on)
5. `node tests/make-model-fixtures.mjs --large .dsh-v-explorer/model-fixtures` generates large samples: 80MB shows progress and cancels on tab close; 350MB triggers the limit notice and opens after raising the cap to 500MB
6. Open/close the same tab ten times and watch memory in Task Manager / the performance panel; switch host light/dark and confirm the viewport background and toolbar colors follow
7. Have a turn produce a model (`write` a small `.obj`/`.gltf`, or `present tests/fixtures/models/cube.glb`) → the turn tail shows the model bar; clicking "3D preview" opens the 3D view directly in the right Sidebar
8. `present` one `.md` and one `.glb` in the same turn → the glb card shows the "3D preview" action, the md card does not
9. A turn producing 10 models → the bar lists the first 8 and shows a "+2" fold hint
10. A turn producing only code/docs → no model bar (zero injection); with the `sidebarRight` face temporarily removed or `openResource` throwing, "3D preview" copies the file path with a light notice; light/dark switching carries the bar and action colors

## Security

- Remaining routes (launch / snapshot / bookmarks / events) and excerpt reads confined to the session cwd: lexical + realpath double validation, escapes 403; 10MB cap + binary detection
- Opening actions go through official `desktopFiles`: the Host filesystem mapping verifies the path and the official adapter performs native reveal/association opening; the plugin no longer implements its own file-manager or browser commands
- The `.dsh-v-explorer/` data directory is fully hidden from git via the project's `.git/info/exclude` (idempotent, silent on failure, zero working-tree changes)
- SSE broadcasts bookmark-change events only — no file paths or other session information

## Files & validation

```
package.json / cordis.patch.yml   plugin manifest & loader insert entry
lib/                              host + client bundle + shared module (committed)
src/                              client sources (tabs / change feed / excerpts / renderers)
tests/                            runnable checks (Node, no browser)
```

```
pnpm check                           # syntax + externals drift check
node tests/check-externals-smoke.mjs # externals checker self-verification
node tests/auto-open-smoke.mjs       # side-panel auto-expand smoke
node tests/workspace-path-smoke.mjs  # session resource path utils smoke
node tests/renderer-logic-smoke.mjs  # preview renderer logic smoke
node tests/context-menu-actions-smoke.mjs # shared-menu contributions: target parsing/filtering/folder mention/toggle flip/degradation
node tests/input-facade-smoke.mjs    # composer facade shapes and folder mention serialization
node tests/changes-hub-smoke.mjs     # bookmark change-feed aggregation (root + expanded-directory streams)
node tests/changes-sync-smoke.mjs    # change-feed debounce / absent pruning orchestration
node tests/overlay-placement-smoke.mjs # selection menu viewport placement
node tests/css-transform-smoke.mjs   # theme scope transform smoke
node tests/model-preview-smoke.mjs   # 3D preview pure logic (constants/paths/limits/windowed reads/GLB compression/view bus)
node tests/model-preview-chat-smoke.mjs # in-chat entry pure logic (guard/filter/normalize & dedup/cap fold/coordinate lookup/deep-link fallback)
node tests/image-path-compat-smoke.mjs # in-chat image path compat pure logic (observed shape / keep load / drop v / exclusions / idempotence)
node tests/model-parse-smoke.mjs     # 3D parse smoke (glb/gltf+bin/obj/stl/ply/DRACO/corrupt/empty)
node tests/client-apply-smoke.mjs    # built-bundle apply path smoke (renderers/slots/toolbar/degradation)
node tests/host-smoke.cjs            # host routes + excerpt capture + SSE smoke
node tests/bookmarks-smoke.mjs       # bookmark storage/API/SSE smoke
node tests/ref-shared-smoke.mjs      # reference syntax parse/slice smoke
node tests/verify-install.cjs        # install discovery check (requires profile install)
```

## License

MIT. Third-party code embedded in the client bundle (three.js, MIT) is attributed in [THIRD-PARTY.md](THIRD-PARTY.md).
