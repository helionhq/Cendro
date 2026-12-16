"use client";

import { useEffect, useState } from "react";

export function useMinuteNow() {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 60_000) * 60_000);

  useEffect(() => {
    function tick() {
      setNow((previous) => {
        const next = Math.floor(Date.now() / 60_000) * 60_000;
        return previous === next ? previous : next;
      });
    }
    tick();
    const interval = window.setInterval(tick, 30_000);
    return () => window.clearInterval(interval);
  }, []);

  return now;
}
