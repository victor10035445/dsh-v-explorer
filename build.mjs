/**
 * dsh-v-explorer 客户端构建：
 * esbuild 把 src/client.jsx 打包成 factory 形式的 lib/client.js
 * （window.__ModuleLoader__.load({ id, factory, meta }) 包裹；react / @deepseek-ai/*
 *  全部 external，由 DSH client-modules 的引导基线提供；markdown-it 打进包内）。
 *
 * 样式通道（0.2.2-rc.2 起的客户端模块元信息 `meta.stylesheets`）：
 *  - 两份样式描述——`reader-theme.css` 与 `explorer.css`（键是稳定的路径形态标识，
 *    无真实文件对应）；`text(context)` 直返构建期字符串，不调用 context.asset()。
 *  - Reader Pro 主题：`src/markdown-reader-pro.css` 是**单一来源**，构建期经
 *    transformReaderCss（src/reader-css.transform.mjs）做作用域变换后内联进 meta。
 *  - 页型体：`src/explorer.css` 是**单一来源**，构建期原样内联进 meta。
 *  - CSS 文本不进 bundle factory（factory 内不得残留样式文本）；安装/卸载/替换
 *    语义交还 Modules/renderer 通道，插件运行时不手插 <style>。
 * 改样式只需改对应 css 文件然后重新 `pnpm build`。
 */
import { readFileSync, writeFileSync } from "node:fs";
import * as esbuild from "esbuild";
import { transformReaderCss } from "./src/reader-css.transform.mjs";

/** Reader Pro 主题（作用域化）与页型体 CSS：构建期生成，唯一落点是 bundle meta。 */
const readerCss = transformReaderCss(
  readFileSync(new URL("./src/markdown-reader-pro.css", import.meta.url), "utf8")
);
const explorerCss = readFileSync(new URL("./src/explorer.css", import.meta.url), "utf8");

/** Bundle 元信息（官方 0.3.0-rc.2 产物同形：meta 是返回 { stylesheets } 的工厂）。 */
const meta = `meta: () => ({ stylesheets: {
  "reader-theme.css": { text: () => ${JSON.stringify(readerCss)} },
  "explorer.css": { text: () => ${JSON.stringify(explorerCss)} }
} })`;

const banner = `/*! dsh-v-explorer — bundles three.js 0.187.0 (MIT, Copyright © 2010-2026 three.js authors); see THIRD-PARTY.md. */
window.__ModuleLoader__.load({ id: "dsh-v-explorer", factory: (require) => {
"use strict";
var module = { exports: {} };
var exports = module.exports;`;

const footer = `return module.exports;
}, ${meta} });`;

await esbuild.build({
  entryPoints: ["src/client.jsx"],
  bundle: true,
  format: "cjs",
  platform: "browser",
  target: "es2022",
  jsx: "automatic",
  outfile: "lib/client.js",
  banner: { js: banner },
  footer: { js: footer },
  external: ["react", "react/jsx-runtime", "react-dom", "@deepseek-ai/*"],
  minify: true,
  legalComments: "none",
  logLevel: "info"
});

/* 「引用」token 共享模块：纯 ESM、零依赖，原样复制给宿主端
   （lib/index.js import "./ref-shared.js"）；客户端侧已由 esbuild 打进包内。 */
writeFileSync(
  new URL("./lib/ref-shared.js", import.meta.url),
  readFileSync(new URL("./src/ref-shared.mjs", import.meta.url))
);
