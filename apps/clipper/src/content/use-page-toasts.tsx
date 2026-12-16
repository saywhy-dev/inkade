import { useCallback, useRef, useState } from "react";
import type { ToastInput } from "./page-actions.ts";
import type { InkToastItem } from "./ui/InkToast.tsx";

export type ToastItem = InkToastItem;
export type PushToast = (item: ToastInput) => void;

export function usePageToasts(): {
  readonly toasts: readonly InkToastItem[];
  readonly pushToast: PushToast;
  readonly dismissToast: (id: number) => void;
} {
  const [toasts, setToasts] = useState<readonly InkToastItem[]>([]);
  const nextToastSeq = useRef(0);

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((x) => x.id !== id));
  }, []);

  const pushToast = useCallback<PushToast>((item) => {
    nextToastSeq.current += 1;
    const id = Date.now() * 1000 + nextToastSeq.current;
    const durationMs =
      item.durationMs ?? (item.kind === "error" || item.onAction || item.openUrl ? 5500 : 3400);
    setToasts((prev) => {
      const evicted = prev.length >= 4 ? prev.slice(0, prev.length - 3) : [];
      for (const old of evicted) {
        old.onCommit?.();
      }
      return [...prev.slice(-3), { ...item, id, durationMs }];
    });
  }, []);

  return { toasts, pushToast, dismissToast };
}
