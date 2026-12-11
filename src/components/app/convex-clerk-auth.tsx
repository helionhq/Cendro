"use client";

import { useAuth } from "@clerk/nextjs";
import { ConvexProviderWithAuth, useConvexAuth } from "convex/react";
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { boundGetToken } from "@/lib/clerk-token";

type RetryState = { attempt: number; failures: number; retry: () => void; recovered: () => void };

const RetryContext = createContext<RetryState | null>(null);

function useRetry() {
  const retry = useContext(RetryContext);
  if (!retry) throw new Error("Missing Convex auth retry provider");
  return retry;
}

// Mirrors convex/react-clerk's adapter, plus a token deadline and a retry
// generation: Convex treats a null token as final until setAuth runs again.
function useClerkAuthForConvex() {
  const { isLoaded, isSignedIn, sessionId, orgId, orgRole, sessionClaims, getToken } = useAuth();
  const { attempt } = useRetry();
  const fetchToken = useMemo(() => boundGetToken(getToken), [getToken]);
  const fetchAccessToken = useCallback(
    ({ forceRefreshToken }: { forceRefreshToken: boolean }) =>
      fetchToken(sessionClaims?.aud === "convex"
        ? { skipCache: forceRefreshToken }
        : { template: "convex", skipCache: forceRefreshToken }),
    // Convex re-runs setAuth when this identity changes, so the principal and
    // retry generation belong here even though the call doesn't read them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [fetchToken, sessionId, orgId, orgRole, sessionClaims?.aud, attempt],
  );
  return useMemo(
    () => ({ isLoading: !isLoaded, isAuthenticated: isSignedIn ?? false, fetchAccessToken }),
    [isLoaded, isSignedIn, fetchAccessToken],
  );
}

function RetryFailedAuth() {
  const { isLoaded, isSignedIn, sessionId } = useAuth();
  const { isLoading, isAuthenticated } = useConvexAuth();
  const retry = useRetry();

  useEffect(() => {
    if (isAuthenticated) retry.recovered();
  }, [isAuthenticated, retry]);

  useEffect(() => {
    if (!isLoaded || !isSignedIn || isLoading || isAuthenticated) return;
    const timer = setTimeout(retry.retry, Math.min(5_000 * 2 ** Math.min(retry.failures, 4), 60_000));
    return () => clearTimeout(timer);
  }, [isLoaded, isSignedIn, sessionId, isLoading, isAuthenticated, retry]);
  return null;
}

export function ConvexClerkAuthProvider({ client, children }: {
  client: React.ComponentProps<typeof ConvexProviderWithAuth>["client"];
  children?: React.ReactNode;
}) {
  const { sessionId } = useAuth();
  const [state, setState] = useState({ sessionId, attempt: 0, failures: 0 });
  const current = state.sessionId === sessionId ? state : { sessionId, attempt: 0, failures: 0 };
  const retry = useCallback(() => setState((previous) => {
    const base = previous.sessionId === sessionId ? previous : { sessionId, attempt: 0, failures: 0 };
    return { sessionId, attempt: base.attempt + 1, failures: base.failures + 1 };
  }), [sessionId]);
  const recovered = useCallback(() => setState((previous) =>
    previous.sessionId === sessionId && previous.failures > 0 ? { ...previous, failures: 0 } : previous,
  ), [sessionId]);
  const value = useMemo(
    () => ({ attempt: current.attempt, failures: current.failures, retry, recovered }),
    [current.attempt, current.failures, retry, recovered],
  );
  return (
    <RetryContext.Provider value={value}>
      <ConvexProviderWithAuth client={client} useAuth={useClerkAuthForConvex}>
        <RetryFailedAuth />
        {children}
      </ConvexProviderWithAuth>
    </RetryContext.Provider>
  );
}
