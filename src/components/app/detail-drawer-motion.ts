"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

const DETAIL_DRAWER_CLOSE_EVENT = "cendro:detail-drawer-close";

type DetailDrawerCloseEvent = CustomEvent<{ base: string }>;

export function requestDetailDrawerClose(base: string) {
  if (typeof window === "undefined") return false;
  const event = new CustomEvent(DETAIL_DRAWER_CLOSE_EVENT, { detail: { base }, cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

export function useDetailDrawerClose(base: string, isOpen: boolean, selectedDetailId: string | null | undefined) {
  const router = useRouter();
  const [closing, setClosing] = useState(false);

  const close = useCallback((target = base) => {
    setClosing(true);
    router.push(target);
  }, [base, router]);

  useEffect(() => {
    function onClose(event: Event) {
      const closeEvent = event as DetailDrawerCloseEvent;
      if (closeEvent.detail?.base !== base) return;
      event.preventDefault();
      close(closeEvent.detail.base);
    }

    window.addEventListener(DETAIL_DRAWER_CLOSE_EVENT, onClose);
    return () => window.removeEventListener(DETAIL_DRAWER_CLOSE_EVENT, onClose);
  }, [base, close]);

  useEffect(() => {
    if (!isOpen) setClosing(false);
  }, [isOpen]);

  useEffect(() => {
    setClosing(false);
  }, [selectedDetailId]);

  return { closing, close };
}
