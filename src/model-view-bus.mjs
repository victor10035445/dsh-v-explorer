/**
 * model-view-bus.mjs — 3D 预览的 tab 级视图状态（渲染器体 ↔ 工具栏控件共享）。
 *
 * 渲染器体与 `sidebar.right.tab.document.action` 工具栏是**两次独立注册**，
 * 官方 slots 的共享 store 面要求 `@deepseek-ai/dsh-client-store` 的 defineStore
 * 句柄；本插件不引入该模块，改用同语义的模块级总线：
 *  - 视图态（ready / wireframe / grid / orbit）按 tab id 存，tab 存续期保留（切走再
 *    切回恢复线框/网格/环绕开关），tab 关闭（tab.signal abort）时由渲染器体 forget 掉；
 *  - 相机姿态不进响应式快照（拖动时每帧都在变，进快照会让工具栏每帧重渲染），
 *    单独存 Map，仅渲染器体读写；
 *  - 「重置视角」是动作而非状态，走 command 通道。
 *
 * 纯 JS，无 React/DOM，node 可直接测（tests/model-preview-smoke.mjs）。
 */

/** 视图默认态：线框关、网格地面开、自动环绕开（与 MODEL_VIEW_DEFAULTS 保持一致）。 */
export const MODEL_VIEW_EMPTY = Object.freeze({ ready: false, wireframe: false, grid: true, orbit: true });

/** tab id → 视图态（缺省用 MODEL_VIEW_EMPTY，保证快照引用稳定）。 */
export function createModelViewBus() {
  const views = new Map();
  const cameras = new Map();
  const viewListeners = new Map();
  const commandListeners = new Map();

  const listenersOf = (map, tabId) => map.get(tabId) ?? new Set();
  const emit = (map, tabId, payload) => {
    for (const listener of [...listenersOf(map, tabId)]) {
      try {
        listener(payload);
      } catch {
        /* 单个订阅者异常不拖垮总线 */
      }
    }
  };
  const listen = (map, tabId, listener) => {
    if (!listenersOf(map, tabId).has(listener)) {
      const set = listenersOf(map, tabId);
      set.add(listener);
      map.set(tabId, set);
    }
    return () => {
      const set = map.get(tabId);
      if (!set) return;
      set.delete(listener);
      if (set.size === 0) map.delete(tabId);
    };
  };

  return {
    /** 某 tab 的当前视图态（无记录时返回同一个 frozen 空态）。 */
    getSnapshot(tabId) {
      return views.get(tabId) ?? MODEL_VIEW_EMPTY;
    },

    /** 订阅某 tab 的视图态变化（useSyncExternalStore 形态）。 */
    subscribe(tabId, listener) {
      return listen(viewListeners, tabId, listener);
    },

    /** 合并写入视图态；与现值相同则跳过通知。 */
    patch(tabId, partial) {
      if (tabId === null || tabId === undefined) return;
      const current = this.getSnapshot(tabId);
      let next = current;
      for (const [key, value] of Object.entries(partial ?? {})) {
        if (next[key] === value) continue;
        if (next === current) next = { ...current };
        next[key] = value;
      }
      if (next === current) return;
      views.set(tabId, next);
      emit(viewListeners, tabId, next);
    },

    /** 相机姿态（非响应式；拖动时只写 Map，不触发重渲染）。 */
    setCamera(tabId, camera) {
      if (tabId === null || tabId === undefined) return;
      if (camera === null || camera === undefined) cameras.delete(tabId);
      else cameras.set(tabId, camera);
    },

    getCamera(tabId) {
      return cameras.get(tabId);
    },

    /** 工具栏动作 → 渲染器体（reset 等一次性命令）。 */
    command(tabId, kind, payload) {
      emit(commandListeners, tabId, { kind, payload });
    },

    onCommand(tabId, listener) {
      return listen(commandListeners, tabId, listener);
    },

    /** tab 关闭或渲染器卸载：丢掉该 tab 的全部记录。 */
    forget(tabId) {
      views.delete(tabId);
      cameras.delete(tabId);
      commandListeners.delete(tabId);
      emit(viewListeners, tabId, MODEL_VIEW_EMPTY);
    },

    /** 测试/插件卸载辅助：清空全部记录。 */
    clear() {
      views.clear();
      cameras.clear();
      viewListeners.clear();
      commandListeners.clear();
    }
  };
}

/** 渲染器体与工具栏共享的单例。 */
export const modelViewBus = createModelViewBus();
