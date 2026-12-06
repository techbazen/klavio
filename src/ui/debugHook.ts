/**
 * window.__klavio: a small handle for automated tests and for support ("copy diagnostics").
 * It exposes nothing that the user could not already do through the UI.
 */
export const debugHook: Record<string, unknown> = {};

export function installDebugHook() {
  if (typeof window !== 'undefined') (window as unknown as { __klavio: typeof debugHook }).__klavio = debugHook;
}
