export type GetToken = (options: { template?: string; skipCache?: boolean }) => Promise<string | null>;

export const CLERK_GET_TOKEN_TIMEOUT_MS = 10_000;

// Clerk's getToken can wait on an in-flight fetch with no deadline, and Convex
// stays unauthenticated until it settles. A null lets the auth retry take over.
export function boundGetToken(getToken: GetToken, timeoutMs = CLERK_GET_TOKEN_TIMEOUT_MS): GetToken {
  return async (options) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        console.warn("[cendro] Clerk token request timed out");
        resolve(null);
      }, timeoutMs);
    });
    const attempt = Promise.resolve()
      .then(() => getToken(options))
      .catch(() => {
        console.warn("[cendro] Clerk token request failed");
        return null;
      });
    try {
      return await Promise.race([attempt, timeout]);
    } finally {
      clearTimeout(timer);
    }
  };
}
