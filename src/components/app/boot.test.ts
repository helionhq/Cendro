import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SHELL_AUTO_RELOAD_MS, SHELL_STALL_MS, useShellStall } from "./shell-stall";
import { createMockElement } from "./test-dom";
import { ConvexClerkAuthProvider } from "./convex-clerk-auth";

const clerkState = vi.hoisted(() => ({ signedIn: true, sessionId: "session-a", orgId: null as string | null, token: null as string | null, calls: [] as unknown[] }));
const syncState = vi.hoisted(() => ({ calls: 0, failUntil: 0, missingEmail: false }));
vi.mock("./pwa-agent", () => ({ PwaAgent: () => null }));
vi.mock("@clerk/nextjs", () => {
  const getToken = async (options: unknown) => {
    clerkState.calls.push(options);
    return clerkState.token;
  };
  return { useAuth: () => ({ isLoaded: true, isSignedIn: clerkState.signedIn, sessionId: clerkState.sessionId, orgId: clerkState.orgId, orgRole: null, sessionClaims: null, getToken }) };
});
vi.mock("convex/react", async () => {
  const React = await import("react");
  const AuthContext = React.createContext({ isLoading: true, isAuthenticated: false });
  function ConvexProviderWithAuth({ useAuth, children }: { useAuth: () => { isAuthenticated: boolean; fetchAccessToken: (options: { forceRefreshToken: boolean }) => Promise<string | null> }; children: React.ReactNode }) {
    const auth = useAuth();
    const [state, setState] = React.useState({ isLoading: true, isAuthenticated: false });
    React.useEffect(() => {
      if (!auth.isAuthenticated) {
        setState({ isLoading: false, isAuthenticated: false });
        return;
      }
      let current = true;
      setState({ isLoading: true, isAuthenticated: false });
      void auth.fetchAccessToken({ forceRefreshToken: false }).then((token) => {
        if (current) setState({ isLoading: false, isAuthenticated: !!token });
      });
      return () => { current = false; };
    }, [auth]);
    return React.createElement(AuthContext.Provider, { value: state }, children);
  }
  const sync = async () => {
    syncState.calls++;
    if (syncState.missingEmail) {
      const { ConvexError } = await import("convex/values");
      throw new ConvexError("Authenticated email is required.");
    }
    if (syncState.calls <= syncState.failUntil) throw new Error("temporary failure");
  };
  return {
    ConvexReactClient: class {}, ConvexProviderWithAuth,
    useConvexAuth: () => React.useContext(AuthContext), useMutation: () => sync,
  };
});
function fakeStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

describe("useShellStall", () => {
  let reloadSpy: ReturnType<typeof vi.fn>;
  let result: ReturnType<typeof useShellStall>;
  let root: Root;
  let waiting: boolean;
  let onConvexAuth: boolean;

  function Host() {
    result = useShellStall(waiting, onConvexAuth);
    return null;
  }
  const render = () => act(async () => { root.render(React.createElement(Host)); });
  const advance = (ms: number) => act(async () => { vi.advanceTimersByTime(ms); });
  async function reloadPage() {
    await act(async () => { root.unmount(); });
    root = createRoot(createMockElement());
    await render();
  }

  beforeEach(() => {
    reloadSpy = vi.fn();
    Object.defineProperty(globalThis, "sessionStorage", { value: fakeStorage(), configurable: true });
    Object.defineProperty(globalThis, "location", { value: { reload: reloadSpy }, configurable: true });
    vi.useFakeTimers();
    waiting = true;
    onConvexAuth = false;
    root = createRoot(createMockElement());
  });

  afterEach(async () => {
    await act(async () => { root.unmount(); });
    vi.useRealTimers();
  });

  test("shows the stall card only after the threshold", async () => {
    await render();
    await advance(SHELL_STALL_MS - 1);
    expect(result.stalled).toBe(false);
    await advance(1);
    expect(result.stalled).toBe(true);
  });

  test("reloads automatically at most twice per tab, then leaves the card up", async () => {
    await render();
    await advance(SHELL_AUTO_RELOAD_MS);
    expect(reloadSpy).toHaveBeenCalledTimes(1);
    await reloadPage();
    await advance(SHELL_AUTO_RELOAD_MS);
    expect(reloadSpy).toHaveBeenCalledTimes(2);
    await reloadPage();
    await advance(SHELL_AUTO_RELOAD_MS * 3);
    expect(reloadSpy).toHaveBeenCalledTimes(2);
    expect(result.stalled).toBe(true);
  });

  test("pending Convex auth is never reloaded over the reconnecting client", async () => {
    onConvexAuth = true;
    await render();
    await advance(SHELL_AUTO_RELOAD_MS * 3);
    expect(result.stalled).toBe(true);
    expect(reloadSpy).not.toHaveBeenCalled();
  });

  test("blocked storage turns automatic reloads off but keeps manual retry", async () => {
    const denied = () => { throw new Error("denied"); };
    Object.defineProperty(globalThis, "sessionStorage", { value: { getItem: denied, setItem: denied, removeItem: denied }, configurable: true });
    await render();
    await advance(SHELL_AUTO_RELOAD_MS * 3);
    expect(reloadSpy).not.toHaveBeenCalled();
    act(() => result.retry());
    expect(reloadSpy).toHaveBeenCalledTimes(1);
  });

  test("finishing loading clears the stall and the reload budget", async () => {
    await render();
    await advance(SHELL_AUTO_RELOAD_MS);
    await reloadPage();
    await advance(SHELL_AUTO_RELOAD_MS);
    expect(reloadSpy).toHaveBeenCalledTimes(2);
    waiting = false;
    await render();
    expect(result.stalled).toBe(false);
    waiting = true;
    await render();
    await advance(SHELL_AUTO_RELOAD_MS);
    expect(reloadSpy).toHaveBeenCalledTimes(3);
  });
});

test("mocked adapter policy retries terminal failure and invalidates on session switch", async () => {
  vi.useFakeTimers();
  clerkState.signedIn = true;
  clerkState.sessionId = "session-a";
  clerkState.token = null;
  clerkState.calls = [];
  const root = createRoot(createMockElement());
  try {
    await act(async () => {
      root.render(React.createElement(ConvexClerkAuthProvider, { client: {} as any }));
    });
    expect(clerkState.calls).toEqual([{ template: "convex", skipCache: false }]);

    // No page reload or new Clerk event: the terminal Convex auth failure must
    // schedule a new handshake so this tab recovers when the service returns.
    clerkState.token = "valid-token";
    await act(async () => { vi.advanceTimersByTime(5_000); });
    expect(clerkState.calls).toHaveLength(2);
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(clerkState.calls).toHaveLength(2); // No needless resets after success.

    clerkState.sessionId = "session-b";
    await act(async () => {
      root.render(React.createElement(ConvexClerkAuthProvider, { client: {} as any }));
    });
    expect(clerkState.calls).toHaveLength(3); // Same signed-in boolean, different principal.
  } finally {
    await act(async () => { root.unmount(); });
    vi.useRealTimers();
  }
});

test("mocked adapter policy resets backoff after recovery", async () => {
  vi.useFakeTimers();
  clerkState.signedIn = true;
  clerkState.sessionId = "same-session";
  clerkState.orgId = null;
  clerkState.token = null;
  clerkState.calls = [];
  const root = createRoot(createMockElement());
  try {
    await act(async () => {
      root.render(React.createElement(ConvexClerkAuthProvider, { client: {} as any }));
    });
    await act(async () => { vi.advanceTimersByTime(5_000); });
    clerkState.token = "valid-token";
    await act(async () => { vi.advanceTimersByTime(10_000); });

    // An org change reauthenticates with the same session, and this separate
    // failure must use the initial delay, not the earlier episode's backoff.
    clerkState.token = null;
    clerkState.orgId = "org-2";
    await act(async () => {
      root.render(React.createElement(ConvexClerkAuthProvider, { client: {} as any }));
    });
    const callsBeforeRetry = clerkState.calls.length;
    await act(async () => { vi.advanceTimersByTime(5_000); });
    expect(clerkState.calls).toHaveLength(callsBeforeRetry + 1);
  } finally {
    await act(async () => { root.unmount(); });
    clerkState.orgId = null;
    vi.useRealTimers();
  }
});

test("mocked adapter policy resets backoff on session change", async () => {
  vi.useFakeTimers();
  clerkState.signedIn = true;
  clerkState.sessionId = "unavailable-session";
  clerkState.token = null;
  clerkState.calls = [];
  const root = createRoot(createMockElement());
  try {
    await act(async () => {
      root.render(React.createElement(ConvexClerkAuthProvider, { client: {} as any }));
    });
    for (const delay of [5_000, 10_000, 20_000, 40_000, 60_000]) {
      await act(async () => { vi.advanceTimersByTime(delay); });
    }
    clerkState.sessionId = "new-session";
    await act(async () => {
      root.render(React.createElement(ConvexClerkAuthProvider, { client: {} as any }));
    });
    const callsAfterSwitch = clerkState.calls.length;
    await act(async () => { vi.advanceTimersByTime(5_000); });
    expect(clerkState.calls).toHaveLength(callsAfterSwitch + 1);
  } finally {
    await act(async () => { root.unmount(); });
    vi.useRealTimers();
  }
});

test("profile sync does not retry a missing-email claim until the session changes", async () => {
  vi.useFakeTimers();
  vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "https://example.convex.cloud");
  const { ConvexClientProvider } = await import("./providers");
  clerkState.signedIn = true;
  clerkState.sessionId = "without-email";
  clerkState.token = "valid-token";
  syncState.calls = 0;
  syncState.missingEmail = true;
  const root = createRoot(createMockElement());
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await act(async () => { root.render(React.createElement(ConvexClientProvider, null)); });
    await act(async () => { vi.advanceTimersByTime(120_000); });
    expect(syncState.calls).toBe(1);
    clerkState.sessionId = "another-session";
    await act(async () => { root.render(React.createElement(ConvexClientProvider, null)); });
    expect(syncState.calls).toBe(2);
  } finally {
    await act(async () => { root.unmount(); });
    error.mockRestore();
    syncState.missingEmail = false;
    vi.unstubAllEnvs();
    vi.useRealTimers();
  }
});

test("profile sync eventually succeeds after more than four transient failures without reloading", async () => {
  vi.useFakeTimers();
  vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "https://example.convex.cloud");
  const { ConvexClientProvider } = await import("./providers");
  clerkState.signedIn = true;
  clerkState.token = "valid-token";
  syncState.calls = 0;
  syncState.failUntil = 4;
  syncState.missingEmail = false;
  const root = createRoot(createMockElement());
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    await act(async () => { root.render(React.createElement(ConvexClientProvider, null)); });
    for (const delay of [1_000, 2_000, 4_000, 8_000]) {
      await act(async () => { vi.advanceTimersByTime(delay); });
    }
    expect(syncState.calls).toBe(5);
  } finally {
    await act(async () => { root.unmount(); });
    warn.mockRestore();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  }
});
