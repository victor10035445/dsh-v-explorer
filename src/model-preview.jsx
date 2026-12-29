/**
 * model-preview.jsx — 3D 模型预览渲染器（官方 documentPreviews · loading:'renderer'）。
 *
 * 官方契约要点（0.2.1-rc.5，`dsh-client-ui-sidebar-documentpreview`）：
 *  - definition 元数据与渲染器体分开注册：body 挂 `sidebar.right.tab.document`
 *    键控子槽（key = 渲染器 id），工具栏控件挂 `sidebar.right.tab.document.action`
 *    同键槽；
 *  - `loading:'renderer'` 档的 `content = {kind:'renderer', revision, loaded, failed,
 *    reload}`；渲染器自管字节读取，成功后 `loaded(version)` 上报显示版本并喂官方
 *    变更检测/自动刷新，失败调用 `failed()`；
 *  - 体 props 还带 `resourceAddress / addResource / setResources / useTabInfo / t`。
 *
 * 本文件只做编排与 UI；纯逻辑在 model-preview-shared.mjs，three 在 model-three.mjs，
 * 视图态在 model-view-bus.mjs（都可 node 测）。
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { services } from "./services.mjs";
import { createViewport, disposeObject, parseModelObject } from "./model-three.mjs";
import {
  MODEL_EXTENSIONS,
  MODEL_SIZE_LIMIT_MAX,
  MODEL_SIZE_LIMIT_PRESETS,
  MODEL_SIZE_LIMIT_STORAGE_KEY,
  MODEL_VIEW_DEFAULTS,
  ModelLoadError,
  clampSizeLimit,
  dependencyAddress,
  formatBytes,
  isModelExtension,
  modelExtensionOf,
  modelPreviewDefinition,
  parseSessionFileAddress,
  parseStoredSizeLimit,
  progressPercent,
  readModelBytes,
  remoteFailureError
} from "./model-preview-shared.mjs";
import { MODEL_VIEW_EMPTY, modelViewBus } from "./model-view-bus.mjs";
import { isAbsoluteWorkspacePath, joinWorkspacePath } from "./workspace-path.mjs";
import { sessionCwdOf } from "./session-cwd.mjs";

export { MODEL_EXTENSIONS, modelPreviewDefinition };

/** 上限偏好读取（localStorage 守卫；损坏值回退默认）。 */
function readSizeLimit() {
  try {
    if (typeof localStorage === "undefined") return undefined;
    return parseStoredSizeLimit(localStorage.getItem(MODEL_SIZE_LIMIT_STORAGE_KEY)) ?? undefined;
  } catch {
    return undefined;
  }
}

function persistSizeLimit(limit) {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(MODEL_SIZE_LIMIT_STORAGE_KEY, String(limit));
  } catch {
    /* 隐私模式等写失败：仅本次会话生效 */
  }
}

/** tab 级视图态订阅（useSyncExternalStore）。 */
export function useModelView(tabId) {
  const subscribe = useCallback(
    (listener) => (tabId === null || tabId === undefined ? () => {} : modelViewBus.subscribe(tabId, listener)),
    [tabId]
  );
  const snapshot = useCallback(
    () => (tabId === null || tabId === undefined ? MODEL_VIEW_EMPTY : modelViewBus.getSnapshot(tabId)),
    [tabId]
  );
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/** 任意异常 → ModelLoadError（Abort 返回 null）。 */
function toModelError(error) {
  if (error instanceof ModelLoadError) return error;
  if (error?.name === "AbortError") return null;
  return new ModelLoadError("parse", error?.message ?? String(error));
}

/** 错误态文案：kind 决定正文/提示/动作。 */
function describeError(error, tr) {
  const hintFor = (extension) =>
    ["glb", "stl", "ply"].includes(extension) ? tr("mp.binaryHint") : tr("mp.switchHint");
  switch (error?.kind) {
    case "size":
      return {
        body: tr("mp.errSize", { size: formatBytes(error.bytes), limit: formatBytes(error.limit) }),
        hint: tr("mp.errSizeHint"),
        size: true
      };
    case "draco":
      return { body: tr("mp.errDraco"), hint: hintFor(error.extension) };
    case "compressed":
      return {
        body: tr("mp.errCompressed", { extension: error.extension ?? "" }),
        hint: hintFor(error.extension)
      };
    case "deps":
      return {
        body: tr("mp.errDeps", { names: (error.missing ?? []).slice(0, 4).join("、") }),
        hint: tr("mp.switchHint")
      };
    case "empty":
      return { body: tr("mp.errEmpty") };
    case "address":
      return { body: tr("mp.errAddress") };
    case "remote":
      return { body: tr("mp.errRemote") };
    case "webgl":
      return { body: tr("mp.errWebgl") };
    case "read":
      return { body: tr("mp.errRead", { message: error.message ?? "" }), hint: hintFor(error.extension) };
    default:
      return {
        body: tr("mp.errParse", { message: error?.message ?? "" }),
        hint: hintFor(error?.extension)
      };
  }
}

/* ------------------------------------------------------------------ *
 * 渲染器体
 * ------------------------------------------------------------------ */

export function ModelPreviewBody({ resourceAddress, content, useTabInfo, t, addResource, setResources }) {
  const tr = useCallback(
    (key, params) => (typeof t === "function" ? t(key, params) : key),
    [t]
  );
  const info = typeof useTabInfo === "function" ? useTabInfo() : null;
  const tab = info?.tab;
  const tabId = tab?.id ?? null;
  const tabSignal = tab?.signal;

  const containerRef = useRef(null);
  const viewportRef = useRef(null);
  const viewportErrorRef = useRef(null);
  const requestRef = useRef(null);
  const lastLoadRef = useRef(null);
  const [phase, setPhase] = useState({ kind: "loading", received: 0, total: undefined, parsing: false });
  const [missing, setMissing] = useState([]);
  const [limit, setLimit] = useState(() => clampSizeLimit(readSizeLimit()));

  const request = content?.kind === "renderer" ? content : null;
  requestRef.current = request;
  const revision = request?.revision;

  const view = useModelView(tabId);

  /* 视口：挂载即建，卸载即释放（GPU 资源不随 tab 常驻）。 */
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;
    let viewport;
    try {
      viewport = createViewport(container, {
        onCameraChange: (camera) => modelViewBus.setCamera(tabId, camera)
      });
    } catch (error) {
      const modelError = toModelError(error) ?? new ModelLoadError("webgl", String(error));
      viewportErrorRef.current = modelError;
      setPhase({ kind: "error", error: modelError });
      requestRef.current?.failed?.();
      return undefined;
    }
    viewportRef.current = viewport;
    const forget = () => modelViewBus.forget(tabId);
    tabSignal?.addEventListener?.("abort", forget, { once: true });
    return () => {
      tabSignal?.removeEventListener?.("abort", forget);
      viewportRef.current = null;
      viewport.dispose();
    };
  }, [tabId, tabSignal]);

  /* 视图开关：工具栏写入总线 → 渲染器体应用到场景。 */
  useEffect(() => {
    viewportRef.current?.setWireframe(view.wireframe);
  }, [view.wireframe]);
  useEffect(() => {
    viewportRef.current?.setGridVisible(view.grid);
  }, [view.grid]);
  useEffect(() => {
    viewportRef.current?.setAutoRotate(view.orbit);
  }, [view.orbit]);

  /* 工具栏「重置视角」。 */
  useEffect(() => {
    if (tabId === null || tabId === undefined) return undefined;
    return modelViewBus.onCommand(tabId, ({ kind }) => {
      if (kind !== "reset") return;
      modelViewBus.setCamera(tabId, null);
      viewportRef.current?.resetView();
    });
  }, [tabId]);

  /* 加载：revision 变化（打开/重载/文件变更）即取消旧加载并重来。
     相机姿态与线框/网格开关在 tab 存续期内保留（切走再切回恢复），
     但同一 tab 内的重载要回到默认态（design D6 / spec 工具栏条款）。 */
  useEffect(() => {
    if (!request || revision === undefined) return undefined;
    /* WebGL 不可用：视口 effect 已落错误态，这里只把官方 failed 态补上，不再走加载。 */
    if (viewportErrorRef.current) {
      setPhase({ kind: "error", error: viewportErrorRef.current });
      requestRef.current?.failed?.();
      return undefined;
    }
    const controller = new AbortController();
    const onTabAbort = () => controller.abort();
    tabSignal?.addEventListener?.("abort", onTabAbort, { once: true });
    let cancelled = false;

    const remembered = lastLoadRef.current;
    const reload = remembered !== null && remembered.tabId === tabId;
    lastLoadRef.current = { tabId, revision };

    viewportRef.current?.detach();
    modelViewBus.patch(tabId, { ready: false });
    setMissing([]);
    if (reload) {
      modelViewBus.setCamera(tabId, null);
      modelViewBus.patch(tabId, { ...MODEL_VIEW_DEFAULTS });
    }
    setPhase({ kind: "loading", received: 0, total: undefined, parsing: false });
    setResources?.([]);

    const remote = services.ctxRef.current?.remote?.workspaceFiles;
    const parsed = parseSessionFileAddress(resourceAddress);
    const extension = parsed ? modelExtensionOf(parsed.path) : modelExtensionOf(String(resourceAddress ?? ""));

    const run = async () => {
      try {
        if (!parsed) throw new ModelLoadError("address", "resource address is not a session file address");
        if (!isModelExtension(extension)) throw new ModelLoadError("parse", `unsupported suffix "${extension}"`);
        if (!remote) throw new ModelLoadError("remote", "workspaceFiles remote is unavailable");
        const cwd = sessionCwdOf(services.ctxRef.current, parsed.sessionId);
        const mainPath = joinWorkspacePath(cwd, parsed.path);
        if (!isAbsoluteWorkspacePath(mainPath)) {
          throw new ModelLoadError("address", "model path could not be resolved to an absolute path");
        }

        const read = await readModelBytes({
          remote,
          sessionId: parsed.sessionId,
          path: mainPath,
          limit,
          signal: controller.signal,
          onProgress: (progress) => {
            if (cancelled) return;
            setPhase({ kind: "loading", received: progress.received, total: progress.total, parsing: false });
          }
        });
        if (cancelled) return;

        setPhase({ kind: "loading", received: read.bytes, total: read.bytes, parsing: true });
        const parsedModel = await parseModelObject({
          extension,
          bytes: read.data,
          signal: controller.signal,
          onDependency: (absolutePath) => addResource?.(dependencyAddress(parsed.sessionId, absolutePath)),
          readDependency: async (relativePath) => {
            /* 0.4.0-rc.1 官方例外：相对依赖目标可走 readBytes 的相对 path，
               但 options.baseFile 必须为主文件的绝对路径；此分支不经
               workspaceLocation（helper 只接受绝对 path）。 */
            const result = await remote.readBytes(
              parsed.sessionId,
              { path: relativePath },
              { baseFile: mainPath },
              controller.signal
            );
            if (!result?.ok) throw remoteFailureError(result?.error);
            return result.value;
          }
        });
        if (cancelled) {
          if (parsedModel?.root) disposeObject(parsedModel.root);
          return;
        }
        const viewport = viewportRef.current;
        if (!viewport) {
          disposeObject(parsedModel.root);
          return;
        }
        viewport.attach(parsedModel.root, { restoreCamera: modelViewBus.getCamera(tabId) });
        const snapshot = modelViewBus.getSnapshot(tabId);
        viewport.setWireframe(snapshot.wireframe);
        viewport.setGridVisible(snapshot.grid);
        viewport.setAutoRotate(snapshot.orbit);
        setMissing(parsedModel.missing ?? []);
        setPhase({ kind: "ready" });
        modelViewBus.patch(tabId, { ready: true });
        const version = typeof read.version === "string" && read.version !== "" ? read.version : undefined;
        if (version !== undefined) requestRef.current?.loaded?.(version);
      } catch (error) {
        if (cancelled || controller.signal.aborted) return;
        const modelError = toModelError(error);
        if (!modelError) return;
        if (modelError.extension === undefined) modelError.extension = extension;
        setPhase({ kind: "error", error: modelError });
        modelViewBus.patch(tabId, { ready: false });
        requestRef.current?.failed?.();
      } finally {
        tabSignal?.removeEventListener?.("abort", onTabAbort);
      }
    };
    void run();

    return () => {
      cancelled = true;
      controller.abort();
      tabSignal?.removeEventListener?.("abort", onTabAbort);
      viewportRef.current?.detach();
      /* tab 已关闭时 forget 已清掉记录，别再给死 tab 写回状态。 */
      if (!tabSignal?.aborted) modelViewBus.patch(tabId, { ready: false });
    };
    /* request 每次渲染都是新对象（官方 useMemo 只按内容 re-create），不能进依赖。 */
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revision, resourceAddress, limit, tabId, tabSignal]);

  const changeLimit = (next) => {
    const value = clampSizeLimit(next);
    persistSizeLimit(value);
    setLimit(value);
  };

  return (
    <div className="dve-mp" data-dve-model-preview>
      <div className="dve-mpStage" ref={containerRef} data-dve-model-stage />
      {phase.kind === "loading" && (
        <LoadingOverlay
          received={phase.received}
          total={phase.total}
          parsing={phase.parsing}
          tr={tr}
        />
      )}
      {phase.kind === "error" && (
        <ErrorOverlay
          error={phase.error}
          tr={tr}
          onRetry={() => requestRef.current?.reload?.()}
          limit={limit}
          onLimit={changeLimit}
        />
      )}
      {phase.kind === "ready" && missing.length > 0 && (
        <div className="dve-mpNotice" role="status">
          {tr("mp.missingDeps", { names: missing.slice(0, 4).join("、") })}
        </div>
      )}
    </div>
  );
}

function LoadingOverlay({ received, total, parsing, tr }) {
  const percent = progressPercent(received, total);
  return (
    <div className="dve-mpOverlay" aria-live="polite" data-dve-model-loading>
      <div className="dve-mpSpinner" aria-hidden="true" />
      <div className="dve-mpStatus">{parsing ? tr("mp.parsing") : tr("mp.loading")}</div>
      {!parsing && (
        <>
          <div
            className={"dve-mpBar" + (percent === null ? " dve-mpBar--indeterminate" : "")}
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent ?? undefined}
          >
            <div className="dve-mpBarFill" style={percent === null ? undefined : { width: `${percent}%` }} />
          </div>
          <div className="dve-mpMeta">
            {total === undefined
              ? tr("mp.progressUnknown", { received: formatBytes(received) })
              : tr("mp.progress", { received: formatBytes(received), total: formatBytes(total) })}
          </div>
        </>
      )}
    </div>
  );
}

function ErrorOverlay({ error, tr, onRetry, limit, onLimit }) {
  const detail = describeError(error, tr);
  const raised = MODEL_SIZE_LIMIT_PRESETS.filter((preset) => preset > limit && preset <= MODEL_SIZE_LIMIT_MAX);
  return (
    <div className="dve-mpOverlay dve-mpOverlay--error" role="alert" data-dve-model-error={error?.kind}>
      <div className="dve-mpErrTitle">{tr("mp.errorTitle")}</div>
      <div className="dve-mpErrBody">{detail.body}</div>
      {detail.hint && <div className="dve-mpErrHint">{detail.hint}</div>}
      <div className="dve-mpErrActions">
        {detail.size &&
          raised.slice(0, 2).map((preset) => (
            <button
              key={preset}
              type="button"
              className="dve-mpBtn"
              data-dve-model-limit={preset}
              onClick={() => onLimit(preset)}
            >
              {tr("mp.raiseLimit", { limit: formatBytes(preset) })}
            </button>
          ))}
        <button type="button" className="dve-mpBtn" onClick={onRetry}>
          {tr("mp.retry")}
        </button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * 预览工具栏控件（sidebar.right.tab.document.action 键控槽）
 * ------------------------------------------------------------------ */

function ResetIcon() {
  return (
    <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
      <path d="M13 8a5 5 0 1 1-1.6-3.7" strokeLinecap="round" />
      <path d="M13 2.6V5.4H10.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function WireframeIcon() {
  return (
    <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.2" aria-hidden="true">
      <path d="M8 1.8 14 5v6L8 14.2 2 11V5Z" strokeLinejoin="round" />
      <path d="M2 5l6 3 6-3M8 8v6.2" strokeLinejoin="round" opacity="0.8" />
    </svg>
  );
}

function GridIcon() {
  return (
    <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.1" aria-hidden="true">
      <path d="M2 11.5h12M2 8h12M2 4.5h12M4.5 2v12M8 2v12M11.5 2v12" opacity="0.9" />
    </svg>
  );
}

function OrbitIcon() {
  return (
    <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.2" aria-hidden="true">
      <circle cx="8" cy="8" r="2.2" />
      <ellipse cx="8" cy="8" rx="6.2" ry="2.9" transform="rotate(-24 8 8)" opacity="0.85" />
      <circle cx="13.1" cy="5.5" r="1" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function ModelPreviewAction({ useTabInfo, t }) {
  const info = typeof useTabInfo === "function" ? useTabInfo() : null;
  const tabId = info?.tab?.id ?? null;
  const view = useModelView(tabId);
  const tr = useCallback((key) => (typeof t === "function" ? t(key) : key), [t]);
  const disabled = !view.ready;

  return (
    <div className="dve-mpTools" data-dve-model-tools>
      <button
        type="button"
        className="dve-mpTool"
        disabled={disabled}
        title={tr("mp.reset")}
        aria-label={tr("mp.reset")}
        data-dve-model-tool="reset"
        onClick={() => modelViewBus.command(tabId, "reset")}
      >
        <ResetIcon />
      </button>
      <button
        type="button"
        className="dve-mpTool"
        disabled={disabled}
        aria-pressed={view.orbit}
        title={tr("mp.orbit")}
        aria-label={tr("mp.orbit")}
        data-dve-model-tool="orbit"
        onClick={() => modelViewBus.patch(tabId, { orbit: !view.orbit })}
      >
        <OrbitIcon />
      </button>
      <button
        type="button"
        className="dve-mpTool"
        disabled={disabled}
        aria-pressed={view.wireframe}
        title={tr("mp.wireframe")}
        aria-label={tr("mp.wireframe")}
        data-dve-model-tool="wireframe"
        onClick={() => modelViewBus.patch(tabId, { wireframe: !view.wireframe })}
      >
        <WireframeIcon />
      </button>
      <button
        type="button"
        className="dve-mpTool"
        disabled={disabled}
        aria-pressed={view.grid}
        title={tr("mp.grid")}
        aria-label={tr("mp.grid")}
        data-dve-model-tool="grid"
        onClick={() => modelViewBus.patch(tabId, { grid: !view.grid })}
      >
        <GridIcon />
      </button>
    </div>
  );
}
