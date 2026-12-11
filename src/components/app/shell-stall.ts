"use client";

import { useCallback, useEffect, useState } from "react";

export const SHELL_STALL_MS = 20_000;
export const SHELL_AUTO_RELOAD_MS = 45_000;
export const SHELL_MAX_AUTO_RELOADS = 2;
const RELOADS_KEY = "cendro.shellReloads";

// Null when the counter can't persist: without it each reload would start at
// zero, so automatic reloads stay off and only the manual retry remains.
function persistedReloads(): number | null {
  try {
    const count = Number(sessionStorage.getItem(RELOADS_KEY)) || 0;
    sessionStorage.setItem(RELOADS_KEY, String(count));
    return count;
  } catch {
    return null;
  }
}

function reload(count: number) {
  try {
    sessionStorage.setItem(RELOADS_KEY, String(count));
  } catch {}
  window.location.reload();
}

// Pending Convex auth is not reloaded: the SDK is already reconnecting, and a
// reload would discard its backoff and its choice of socket route.
export function useShellStall(waiting: boolean, waitingOnConvexAuth: boolean) {
  const [stalled, setStalled] = useState(false);

  useEffect(() => {
    if (!waiting) {
      setStalled(false);
      try {
        sessionStorage.removeItem(RELOADS_KEY);
      } catch {}
      return;
    }
    const timer = setTimeout(() => setStalled(true), SHELL_STALL_MS);
    return () => clearTimeout(timer);
  }, [waiting]);

  useEffect(() => {
    if (!waiting || waitingOnConvexAuth) return;
    const reloads = persistedReloads();
    if (reloads === null || reloads >= SHELL_MAX_AUTO_RELOADS) return;
    const timer = setTimeout(() => reload(reloads + 1), SHELL_AUTO_RELOAD_MS);
    return () => clearTimeout(timer);
  }, [waiting, waitingOnConvexAuth]);

  const retry = useCallback(() => reload((persistedReloads() ?? 0) + 1), []);
  return { stalled, retry };
}
