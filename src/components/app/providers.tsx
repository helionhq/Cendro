"use client";

import { useAuth } from "@clerk/nextjs";
import { ConvexReactClient, useConvexAuth, useMutation } from "convex/react";
import { ConvexError } from "convex/values";
import { useEffect } from "react";
import { api } from "../../../convex/_generated/api";
import { PwaAgent } from "./pwa-agent";
import { ConvexClerkAuthProvider } from "./convex-clerk-auth";
import { recoveringWebSocket } from "@/lib/convex-connection-recovery";

const url = process.env.NEXT_PUBLIC_CONVEX_URL;
const convex = url ? new ConvexReactClient(url, {
  ...(typeof window !== "undefined" && process.env.NEXT_PUBLIC_CONVEX_RELAY === "true" && {
    webSocketConstructor: recoveringWebSocket(WebSocket, window.location.origin),
  }),
}) : null;

function UserSync() {
  const { isSignedIn } = useAuth();
  const { isAuthenticated } = useConvexAuth();
  const sync = useMutation(api.users.syncCurrentUser);

  useEffect(() => {
    if (!isSignedIn || !isAuthenticated) return;
    let cancelled = false;
    const run = async () => {
      for (let attempt = 0; !cancelled; attempt++) {
        try {
          await sync({});
          return;
        } catch (err) {
          if (cancelled) return;
          if (err instanceof ConvexError && err.data === "Authenticated email is required.") {
            console.error("[cendro] user sync requires an email claim; ask an administrator to check this account.");
            return;
          }
          if (attempt % 10 === 0) console.warn("[cendro] user sync failed; retrying");
          await new Promise((resolve) => setTimeout(resolve, Math.min(1000 * 2 ** Math.min(attempt, 6), 60_000)));
        }
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [isAuthenticated, isSignedIn, sync]);

  return null;
}

export function ConvexClientProvider({ children }: { children: React.ReactNode }) {
  if (!convex) return <div className="p-6">Set NEXT_PUBLIC_CONVEX_URL in your environment.</div>;

  return (
    <ConvexClerkAuthProvider client={convex}>
      <UserSync />
      <PwaAgent />
      {children}
    </ConvexClerkAuthProvider>
  );
}
