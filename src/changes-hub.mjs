/**
 * changes-hub.mjs — 会话级 workspaceFiles 变更流的插件聚合订阅。
 *
 * 官方 ChangeFeed 是 resource provider 私有的客户端级单例（provider.d.ts：
 * "One ChangeFeed serves every open file of the Client"），其 per-file follow()
 * 面不对插件开放——插件经生成 Remote 自建托管流（design D3）。约束：
 *  - 0.4.0-rc.1 起 changes 为按目录 watch 的 WorkspaceLocation 形态：
 *    `changes(sessionId, { path: watchPath }, signal)`，第二参经共享 workspaceLocation
 *    helper 构造；宿主目录 watch 只观察直接子项，根 watch 不递归（third V-A2 实测）。
 *  - 因此本 hub 做「根流 + 展开目录流」多目录聚合：会话 cwd 一条根流；当前已展开
 *    目录（书签 tab 经 `setExpandedDirs(sessionId, owner, dirs)` 发布）各一条目录
 *    流。书签 tab 是唯一 owner 面（files 树已让位官方，官方树自带刷新不参与本
 *    hub）；每个书签 tab 一个 owner，owner 之间取并集，同一目录只保留一条流；
 *    根路径与展开集合重合时只留根流。目录流随 owner 撤销/收起即时释放。
 *  - `follow(sessionId, handler)` 对外接口保持不变：所有流帧分发给该会话的全部
 *    follower；最后一个 follower 离开即 dispose 根流与全部目录流。
 *  - `setExpandedDirs` 只影响已有 follower 的会话（无订阅者时不建流）；每个 tab
 *    用稳定 owner 发布当前展开集，同一 owner 重复发布等价集合为 no-op。
 *  - cwd 快照由调用方注入的 getter 读取（sessions.list 的 byId[id].cwd）；快照
 *    未就绪时不建任何流，后续 follow / setExpandedDirs 重读快照，就绪即补建。
 *  - 每条流独立重启：RemoteStream 自带跨代重连，循环退出仅发生在 dispose/致命
 *    错误——后者短暂延迟后重建一次（2s，防雪崩）；归零或不再需要的流立即释放。
 */
import { workspaceLocation } from "./workspace-path.mjs";

const RESTART_DELAY_MS = 2000;

export function createChangesHub(getRemote, getCwd) {
  /** sessionId → { rootPath, streams: Map<key,{watchPath,stream,restartTimer}>, dirOwners, handlers, disposed, error } */
  const sessions = new Map();

  /** cwd getter 容错：缺失/抛错都视为“未就绪”，不阻断 follower 登记。 */
  function resolveCwd(sessionId) {
    try {
      const cwd = typeof getCwd === "function" ? getCwd(sessionId) : undefined;
      return typeof cwd === "string" && cwd !== "" ? cwd : undefined;
    } catch {
      return undefined;
    }
  }

  /** watch 路径的去重键：分隔符归一并去尾斜杠（根路径/展开目录可能来自不同来源）。 */
  function watchKey(value) {
    const normalized = String(value).replace(/\\/g, "/");
    const trimmed = normalized.replace(/\/+$/, "");
    return trimmed === "" ? normalized : trimmed;
  }

  function openStream(sessionId, watchPath) {
    const remote = getRemote();
    if (!remote) throw new Error("remote service unavailable");
    return remote.$stream({
      name: `dsh-v-explorer changes of ${sessionId} (${watchPath})`,
      open: (signal) => remote.workspaceFiles.changes(sessionId, workspaceLocation(watchPath), signal),
      ended: () => new Error(`dsh-v-explorer changes of ${sessionId} (${watchPath}) ended`)
    });
  }

  /** 当前需要订阅的路径：根流优先，其后是 owner 并集里的展开目录（按路径排序）。 */
  function desiredPaths(entry) {
    const desired = new Map();
    if (!entry.rootPath) return desired;
    desired.set(watchKey(entry.rootPath), entry.rootPath);
    const dirs = [];
    for (const owned of entry.dirOwners.values()) {
      for (const dir of owned) dirs.push(dir);
    }
    dirs.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    for (const dir of dirs) {
      const key = watchKey(dir);
      if (key === "" || desired.has(key)) continue;
      desired.set(key, dir);
    }
    return desired;
  }

  function disposeState(state) {
    if (state.restartTimer) {
      clearTimeout(state.restartTimer);
      state.restartTimer = null;
    }
    const stream = state.stream;
    state.stream = null;
    if (stream) {
      Promise.resolve(stream.dispose?.()).catch(() => {});
    }
  }

  function pump(sessionId, entry, key, state) {
    const stream = state.stream;
    (async () => {
      try {
        for await (const item of stream) {
          const frame = item?.value;
          if (!frame) continue;
          try {
            item.accept?.();
          } catch {
            /* accept 失败不影响分发 */
          }
          for (const handler of [...entry.handlers]) {
            try {
              handler(frame);
            } catch {
              /* 单个 handler 异常不拖垮分发 */
            }
          }
        }
      } catch {
        /* dispose 或致命错误：进入下方按需重建 */
      }
      if (entry.streams.get(key) !== state || state.stream !== stream) return;
      state.stream = null;
      if (entry.disposed || sessions.get(sessionId) !== entry || entry.handlers.size === 0) {
        entry.streams.delete(key);
        return;
      }
      if (!desiredPaths(entry).has(key)) {
        entry.streams.delete(key);
        return;
      }
      if (state.restartTimer) return;
      state.restartTimer = setTimeout(() => {
        state.restartTimer = null;
        if (entry.disposed || sessions.get(sessionId) !== entry || entry.handlers.size === 0) return;
        if (entry.streams.get(key) !== state) return;
        /* 摘掉死流后统一 reconcile：新跟随者/新展开目录若在此期间到达，也能一次补齐。 */
        entry.streams.delete(key);
        reconcile(sessionId, entry);
      }, RESTART_DELAY_MS);
      state.restartTimer.unref?.();
    })();
  }

  /** 对齐当前期望集合：新增路径开流，撤销/不再期望的路径释放（根流/目录流统一处理）。 */
  function reconcile(sessionId, entry) {
    if (entry.disposed) return;
    if (!entry.rootPath) {
      const cwd = resolveCwd(sessionId);
      if (!cwd) return; /* cwd 未就绪：不建任何流，等下一次 follow/setExpandedDirs */
      entry.rootPath = cwd;
      entry.error = undefined;
    }
    const desired = desiredPaths(entry);
    for (const [key, state] of [...entry.streams]) {
      if (!desired.has(key)) {
        disposeState(state);
        entry.streams.delete(key);
      }
    }
    for (const [key, watchPath] of desired) {
      if (entry.streams.has(key)) continue;
      let stream;
      try {
        stream = openStream(sessionId, watchPath);
      } catch (error) {
        /* remote 缺席（降级形态）：流不开，follow 仍然登记（无帧到达）；下一次触发重试 */
        entry.error = error;
        break;
      }
      const state = { watchPath, stream, restartTimer: null };
      entry.streams.set(key, state);
      entry.error = undefined;
      pump(sessionId, entry, key, state);
    }
  }

  function ensure(sessionId) {
    let entry = sessions.get(sessionId);
    if (entry) return entry;
    entry = {
      rootPath: undefined,
      streams: new Map(),
      dirOwners: new Map(),
      handlers: new Set(),
      disposed: false,
      error: undefined
    };
    sessions.set(sessionId, entry);
    return entry;
  }

  function sameSet(a, b) {
    if (a.size !== b.size) return false;
    for (const value of a) if (!b.has(value)) return false;
    return true;
  }

  function disposeEntry(entry) {
    entry.disposed = true;
    for (const state of entry.streams.values()) disposeState(state);
    entry.streams.clear();
    entry.dirOwners.clear();
  }

  return {
    /** 登记一个 follower；返回退订函数（最后一个退订 dispose 根流与全部目录流）。 */
    follow(sessionId, handler) {
      const entry = ensure(sessionId);
      entry.handlers.add(handler);
      reconcile(sessionId, entry);
      return () => {
        const current = sessions.get(sessionId);
        if (current !== entry) return;
        entry.handlers.delete(handler);
        if (entry.handlers.size === 0 && !entry.disposed) {
          sessions.delete(sessionId);
          disposeEntry(entry);
        }
      };
    },
    /**
     * 发布某个 owner（书签 tab：`${tab.id}:bookmarks`）当前展开的目录集合。
     * 同一会话可多个书签 tab owner：目录流按并集订阅；空集合即撤销该 owner 的
     * 全部目录流（files 树让位官方后不再有 files 侧发布点）。
     * 无 follower 的会话没有 entry，调用为 no-op（等 follow 建立订阅后再发布）。
     */
    setExpandedDirs(sessionId, owner, dirs) {
      const entry = sessions.get(sessionId);
      if (!entry || entry.disposed || typeof owner !== "string" || owner === "") return;
      const next = new Set();
      if (Array.isArray(dirs)) {
        for (const dir of dirs) {
          if (typeof dir === "string" && dir.trim() !== "") next.add(dir);
        }
      }
      const previous = entry.dirOwners.get(owner);
      if (previous && sameSet(previous, next)) return;
      if (next.size === 0) entry.dirOwners.delete(owner);
      else entry.dirOwners.set(owner, next);
      reconcile(sessionId, entry);
    },
    /** 测试/卸载辅助：全部流立即 dispose。 */
    disposeAll() {
      for (const [sessionId, entry] of [...sessions.entries()]) {
        sessions.delete(sessionId);
        disposeEntry(entry);
      }
    }
  };
}
