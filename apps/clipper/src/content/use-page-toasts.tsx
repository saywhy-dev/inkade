import { CloseIcon } from "@solar-icons/react/linear/close";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ToastInput } from "./page-actions.ts";

export interface ToastItem {
  readonly id: number;
  readonly kind: "info" | "success" | "error";
  readonly text: string;
  readonly openUrl?: string | undefined;
  readonly actionLabel?: string | undefined;
  readonly onAction?: (() => void) | undefined;
  readonly durationMs: number;
}

export type PushToast = (item: ToastInput) => void;

export function usePageToasts(): {
  readonly toasts: readonly ToastItem[];
  readonly pushToast: PushToast;
  readonly dismissToast: (id: number) => void;
} {
  const [toasts, setToasts] = useState<readonly ToastItem[]>([]);
  const nextToastSeq = useRef(0);

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((x) => x.id !== id));
  }, []);

  const pushToast = useCallback<PushToast>((item) => {
    nextToastSeq.current += 1;
    const id = Date.now() * 1000 + nextToastSeq.current;
    const durationMs =
      item.durationMs ?? (item.kind === "error" || item.onAction || item.openUrl ? 6000 : 3600);
    setToasts((prev) => [...prev.slice(-3), { ...item, id, durationMs }]);
  }, []);

  return { toasts, pushToast, dismissToast };
}

export function ToastCard({
  item,
  onDismiss,
  openLabel,
  closeLabel,
}: {
  readonly item: ToastItem;
  readonly onDismiss: (id: number) => void;
  readonly openLabel: string;
  readonly closeLabel: string;
}) {
  const [hovered, setHovered] = useState(false);

  useEffect(() => {
    if (hovered) return;
    const timer = window.setTimeout(() => {
      onDismiss(item.id);
    }, item.durationMs);
    return () => window.clearTimeout(timer);
  }, [item.id, item.durationMs, hovered, onDismiss]);

  return (
    <div
      className={`ink-toast ${item.kind}`}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <span style={{ flex: 1 }}>{item.text}</span>
      {item.actionLabel && item.onAction ? (
        <button
          className="ink-toast-link"
          onClick={() => {
            item.onAction?.();
            onDismiss(item.id);
          }}
          type="button"
        >
          {item.actionLabel}
        </button>
      ) : null}
      {item.openUrl ? (
        <button
          className="ink-toast-link"
          onClick={() => window.open(item.openUrl, "_blank", "noopener,noreferrer")}
          type="button"
        >
          {openLabel}
        </button>
      ) : null}
      <button
        aria-label={closeLabel}
        className="ink-toast-close"
        onClick={() => onDismiss(item.id)}
        type="button"
      >
        <CloseIcon size={13} />
      </button>
    </div>
  );
}
