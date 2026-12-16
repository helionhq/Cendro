type Route = "direct" | "relay";

const ROUTE_TTL_MS = 30 * 60_000;

// Some ISP paths intermittently refuse *.convex.cloud. Only the socket's URL
// changes: the Convex client keeps its auth, subscriptions and backoff across
// a failed upgrade, and the next attempt uses the other route.
export function recoveringWebSocket(Base: typeof WebSocket, appOrigin: string): typeof WebSocket {
  let preferred: Route = "direct";
  let deployment: string | null = null;
  const storageKey = () => `cendro.socketRoute:${deployment}`;
  const remember = () => {
    try {
      sessionStorage.setItem(storageKey(), JSON.stringify({ route: preferred, at: Date.now() }));
    } catch {}
  };
  const recall = (): Route => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey()) ?? "null");
      const age = Date.now() - saved?.at;
      if ((saved?.route === "direct" || saved?.route === "relay") && age >= 0 && age < ROUTE_TTL_MS) return saved.route;
    } catch {}
    return "direct";
  };

  return class extends Base {
    private clientClosed = false;

    constructor(url: string | URL, protocols?: string | string[]) {
      const target = new URL(url);
      const version = target.pathname.match(/^\/api\/(\d+\.\d+\.\d+)\/sync$/)?.[1];
      if (version && deployment !== target.host) {
        deployment = target.host;
        preferred = recall();
      }
      const route: Route = version ? preferred : "direct";
      const relay = new URL(`/api/convex-relay/${version}`, appOrigin);
      relay.protocol = relay.protocol === "https:" ? "wss:" : "ws:";
      super(route === "relay" ? relay.href : url, protocols);
      if (!version) return;

      let opened = false;
      let received = false;
      let confirmed = false;
      const confirm = () => {
        if (confirmed) return;
        confirmed = true;
        preferred = route;
        remember();
      };
      this.addEventListener("open", () => {
        opened = true;
        if (route === "direct") confirm();
      });
      this.addEventListener("message", () => {
        received = true;
        confirm();
      });
      this.addEventListener("close", () => {
        // A relay upgrade only proves Caddy answered; it is healthy once Convex sends a frame.
        if (this.clientClosed || (opened && (route === "direct" || received))) return;
        preferred = route === "direct" ? "relay" : "direct";
        remember();
      });
    }

    override close(code?: number, reason?: string) {
      this.clientClosed = true;
      super.close(code, reason);
    }
  };
}
