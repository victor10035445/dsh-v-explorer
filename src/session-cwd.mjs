/**
 * session-cwd.mjs — 会话 cwd 的 hook-free 读取（sessions.list 快照）。
 *
 * 与 files/bookmarks tab 的 `useSessions(select)` 同源：`byId[sessionId].cwd`。
 * changes-hub 的 watchPath 供给与 chips 的引用校验共用这一处读取；快照未就绪
 * （会话摘要还没到）返回 undefined，调用方据此跳过或等待下一次触发。
 */
export function sessionCwdOf(ctx, sessionId) {
  try {
    const snap = ctx?.sessions?.list?.getSnapshot?.();
    return snap?.byId?.[sessionId]?.cwd;
  } catch {
    return undefined;
  }
}
