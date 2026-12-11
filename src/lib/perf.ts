
const PREFIX = "cendro:perf";

function enabled() {
  if (typeof window === "undefined") return false;
  if (process.env.NODE_ENV === "development") return true;
  try {
    return window.localStorage.getItem(PREFIX) === "1";
  } catch {
    return false;
  }
}

function report(label: string, phase: string, ms: number) {
  console.debug(`[perf] ${label}.${phase} ${Math.round(ms)}ms`);
}

export type InteractionTimer = {
  paint(): void;
  ack(): number;
  catchup(): number;
};

export function startInteraction(label: string): InteractionTimer {
  if (!enabled()) return { paint: () => {}, ack: () => 0, catchup: () => 0 };
  const start = performance.now();
  let painted = false;
  let acked: number | null = null;
  let caughtUp: number | null = null;
  return {
    paint() {
      if (painted) return;
      painted = true;
      requestAnimationFrame(() =>
        requestAnimationFrame(() => report(label, "paint", performance.now() - start)),
      );
    },
    ack() {
      if (acked !== null) return acked;
      acked = performance.now() - start;
      report(label, "ack", acked);
      return acked;
    },
    catchup() {
      if (caughtUp !== null) return caughtUp;
      caughtUp = performance.now() - start;
      report(label, "catchup", caughtUp);
      return caughtUp;
    },
  };
}
