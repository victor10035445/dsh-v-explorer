/**
 * 会话内模型快捷入口纯逻辑冒烟（two-model-preview-in-chat；无 DOM / 无 React）：
 *  1. 守卫：扩展名常量缺失/为空 → 注入面不注册
 *  2. 路径归一化：\→/、./ 前缀、/./ 折叠、盘符大写、cwd 拼接
 *  3. 正文模型路径提取：行内代码 / markdown 链接 / 大写后缀 / 中文路径；
 *     URL、非模型、截断后缀不命中
 *  4. collectTurnModelFiles：produced/presented/closing 聚合 + 去重 + 8 条上限
 *     折叠 + 脏数据防御
 *  5. closingTextOf：turn-tail 节点 text 块拼接与防御性空值
 *  6. presentedCoordinates / presentedPathAt：交付卡片动作 URL → 文件路径反查
 *  7. openModelPreviewAddress：地址形状（cwd 内绝对路径→相对形态）、face
 *     缺失/抛错、无效入参
 * 运行：node tests/model-preview-chat-smoke.mjs
 */
import {
  MODEL_TAIL_LIMIT,
  closingTextOf,
  collectTurnModelFiles,
  inChatModelEntriesDecision,
  modelEntriesAvailable,
  modelPathsInText,
  normalizeModelEntryPath,
  openModelPreviewAddress,
  presentedCoordinates,
  presentedPathAt
} from "../src/model-preview-chat.mjs";

const assert = (cond, message) => {
  if (!cond) throw new Error("FAIL: " + message);
};
const eq = (actual, expected, message) =>
  assert(actual === expected, message + `（actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}）`);
const same = (actual, expected, message) =>
  eq(JSON.stringify(actual), JSON.stringify(expected), message);

/* ---- 1. 守卫 ---- */
eq(MODEL_TAIL_LIMIT, 8, "单 Turn 模型条上限 8");
eq(modelEntriesAvailable(), true, "共享扩展名常量可用 → 允许注册");
eq(modelEntriesAvailable([]), false, "空常量表 → 不注册");
eq(modelEntriesAvailable([""]), false, "空字符串常量 → 不注册");
eq(modelEntriesAvailable([1]), false, "非字符串常量 → 不注册");
same(inChatModelEntriesDecision({ rendererReady: true }), { enabled: true, reason: "" }, "渲染器就位 + 常量可用 → 注册");
same(inChatModelEntriesDecision({ rendererReady: false }), { enabled: false, reason: "renderer" }, "3D 渲染器未就位 → 整体不注册");
same(inChatModelEntriesDecision({ rendererReady: true, extensions: [] }), { enabled: false, reason: "constants" }, "常量缺失 → 整体不注册");
same(inChatModelEntriesDecision(), { enabled: false, reason: "renderer" }, "缺省参数 → 不注册");

/* ---- 2. 路径归一化 ---- */
eq(normalizeModelEntryPath("C:/ws", "./out/hero.glb"), "C:/ws/out/hero.glb", "./ 前缀 + cwd 拼接");
eq(normalizeModelEntryPath("C:/ws", "out\\hero.glb"), "C:/ws/out/hero.glb", "反斜杠归一 + cwd 拼接");
eq(normalizeModelEntryPath("C:/ws", "c:\\ws\\out\\hero.glb"), "C:/ws/out/hero.glb", "盘符大写 + 绝对路径原样");
eq(normalizeModelEntryPath("C:/ws", "C:/ws/out/./hero.glb"), "C:/ws/out/hero.glb", "/./ 段折叠");
eq(normalizeModelEntryPath(undefined, "./out/hero.glb"), "out/hero.glb", "cwd 缺失保留相对形态");
eq(normalizeModelEntryPath("C:/ws", "   "), "", "空白输入 → 空串");
eq(normalizeModelEntryPath("C:/ws", null), "", "非字符串 → 空串");

/* ---- 3. 正文模型路径提取 ---- */
same(
  modelPathsInText("saved to assets/hero.glb and `out/scene.GLB`"),
  ["assets/hero.glb", "out/scene.GLB"],
  "普通文本 + 行内代码（大写后缀）"
);
same(modelPathsInText("[模型](models/thing.gltf)。"), ["models/thing.gltf"], "markdown 链接");
same(modelPathsInText("路径：资产/角色.stl"), ["资产/角色.stl"], "中文路径");
same(modelPathsInText("see https://example.com/a.glb and file:///tmp/b.obj"), [], "URL 不当作本地路径");
same(modelPathsInText("readme.md / foo.glbx / .glb / model.obj2"), [], "非模型、截断后缀、纯扩展名不命中");
same(modelPathsInText(""), [], "空正文");
same(modelPathsInText(undefined), [], "非字符串正文");

/* ---- 4. collectTurnModelFiles ---- */
{
  const collected = collectTurnModelFiles({
    deliverables: {
      produced: [{ path: "out/hero.glb" }, { path: "notes/readme.md" }],
      presented: [{ path: "C:\\ws\\out\\hero.glb" }, { path: "scene.gltf" }]
    },
    closingText: "导出完成：out/hero.glb 与 `scene.gltf`",
    cwd: "C:/ws"
  });
  same(
    collected.entries.map((entry) => entry.path),
    ["C:/ws/out/hero.glb", "C:/ws/scene.gltf"],
    "produced/presented/closing 三源合并去重（相对+绝对同文件只留一条）"
  );
  eq(collected.total, 2, "去重后 total");
  eq(collected.hidden, 0, "未超上限不折叠");
  eq(collected.entries[0].name, "hero.glb", "显示名取末段");
  eq(collected.entries[0].source, "produced", "来源标记 produced");
  eq(collected.entries[1].source, "presented", "来源标记 presented");
}

{
  const produced = Array.from({ length: 10 }, (_, index) => ({ path: `models/m${index}.glb` }));
  const collected = collectTurnModelFiles({ deliverables: { produced }, cwd: "C:/ws", limit: MODEL_TAIL_LIMIT });
  eq(collected.entries.length, 8, "10 个模型截断为 8");
  eq(collected.total, 10, "total 保留真实数量");
  eq(collected.hidden, 2, "折叠提示 +2");
  eq(collected.entries[7].path, "C:/ws/models/m7.glb", "保留前 8 个（原顺序）");
}

{
  const collected = collectTurnModelFiles({
    deliverables: { produced: [{ path: "A.GLB" }, { path: "mesh.Obj" }, { path: "scan.STL" }] },
    cwd: "C:/ws"
  });
  same(
    collected.entries.map((entry) => entry.extension),
    ["glb", "obj", "stl"],
    "大小写混合扩展名不敏感且统一小写"
  );
}

{
  const collected = collectTurnModelFiles({
    deliverables: { produced: "nope", presented: [null, 3, { path: 5 }, {}] },
    closingText: undefined
  });
  eq(collected.entries.length, 0, "脏数据全部忽略");
  eq(collectTurnModelFiles({ cwd: "C:/ws" }).entries.length, 0, "无入参零条目");
  const zero = collectTurnModelFiles({ deliverables: { produced: [{ path: "a.glb" }] }, limit: 0 });
  eq(zero.entries.length, 0, "limit=0 不列条目");
  eq(zero.hidden, 1, "limit=0 全部折叠");
}

/* ---- 5. closingTextOf ---- */
{
  const snapshot = {
    locations: { getTurn: (turn) => (turn === 1 ? ["u", "tail"] : []) },
    nodes: {
      get: (key) =>
        key === "tail"
          ? {
              kind: "turn-tail",
              data: {
                closing: {
                  blocks: [
                    { kind: "text", text: "先看 assets/hero.glb" },
                    { kind: "tool-call" },
                    { kind: "text", text: "再看 b.obj" }
                  ]
                }
              }
            }
          : { kind: "user" }
    }
  };
  eq(closingTextOf(snapshot, 1), "先看 assets/hero.glb\n再看 b.obj", "只拼接 text 块");
  eq(closingTextOf(snapshot, 2), "", "无 turn-tail 节点 → 空串");
  eq(closingTextOf(undefined, 1), "", "快照缺失 → 空串");
  eq(closingTextOf(snapshot, undefined), "", "turn 非法 → 空串");
  eq(
    closingTextOf({ locations: { getTurn: () => ["tail"] }, nodes: { get: () => ({ kind: "turn-tail", data: { closing: null } }) } }, 1),
    "",
    "closing 缺失 → 空串"
  );
}

/* ---- 6. 交付卡片动作坐标与路径反查 ---- */
{
  same(presentedCoordinates("present.open?sessionId=s1&seq=42&index=0"), { sessionId: "s1", seq: 42, index: 0 }, "解析动作 URL");
  eq(presentedCoordinates("present.open"), null, "无 query");
  eq(presentedCoordinates("present.open?sessionId=&seq=1&index=0"), null, "缺 sessionId");
  eq(presentedCoordinates("present.open?sessionId=s1&seq=a&index=0"), null, "seq 非数字");
  eq(presentedCoordinates("present.open?sessionId=s1&seq=1&index=-1"), null, "index 为负");
  eq(presentedCoordinates(new URL("https://example.com/present.open?sessionId=s1&seq=1&index=0")), null, "非字符串");
}

{
  const turnData = (presented) => ({
    data: { get: (key) => (key === "deliverables" ? { presented } : undefined) }
  });
  const snapshot = {
    timeline: {
      turns: new Map([
        [1, turnData([{ seq: 10, index: 0, path: "old.glb" }])],
        [2, turnData([{ seq: 42, index: 1, path: "C:\\ws\\scene.glb" }, { seq: 42, index: 0, path: 7 }])],
        [3, { data: {} }]
      ])
    }
  };
  eq(presentedPathAt(snapshot, 42, 1), "C:\\ws\\scene.glb", "按 seq+index 命中");
  eq(presentedPathAt(snapshot, 42, 0), null, "路径非字符串 → null");
  eq(presentedPathAt(snapshot, 43, 0), null, "坐标不存在 → null");
  eq(presentedPathAt({}, 1, 0), null, "快照缺失 → null");
  eq(presentedPathAt(undefined, 1, 0), null, "快照为 undefined → null");
}

/* ---- 7. 深链打开 ---- */
{
  const calls = [];
  const ok = openModelPreviewAddress({ openResource: (address) => calls.push(address) }, "s1", "C:/ws", "C:/ws/out/hero.glb");
  eq(ok.ok, true, "openResource 成功");
  eq(calls[0], "dsh-resource://file/session/s1/C:/ws/out/hero.glb", "cwd 内绝对路径保留绝对地址（0.4.0-rc.1）");
  eq(ok.address, calls[0], "返回地址与调用一致");

  openModelPreviewAddress({ openResource: (address) => calls.push(address) }, "s1", "C:/ws", "out/hero.glb");
  eq(calls[1], "dsh-resource://file/session/s1/C:/ws/out/hero.glb", "相对路径经 cwd 解析后落到绝对会话地址");

  const unavailable = openModelPreviewAddress(undefined, "s1", "C:/ws", "a.glb");
  eq(unavailable.reason, "unavailable", "face 缺失 → 回退标记");
  eq(openModelPreviewAddress({}, "s1", "C:/ws", "a.glb").reason, "unavailable", "openResource 不是函数 → 回退标记");

  const thrown = openModelPreviewAddress({ openResource: () => { throw new Error("boom"); } }, "s1", "C:/ws", "a.glb");
  eq(thrown.reason, "error", "调用抛错 → 回退标记");
  eq(thrown.message, "boom", "保留错误信息");

  eq(openModelPreviewAddress({ openResource: () => {} }, "", "C:/ws", "a.glb").reason, "invalid", "缺 sessionId");
  eq(openModelPreviewAddress({ openResource: () => {} }, "s1", "C:/ws", "").reason, "invalid", "缺路径");
}

console.log("\nALL MODEL-PREVIEW-CHAT SMOKE TESTS PASSED");
