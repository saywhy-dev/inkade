import { AlertTriangleIcon, CheckCircleIcon, CloseIcon, InfoCircleIcon } from "./page-ui-icons.tsx";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ToastInput } from "./page-actions.ts";

export interface ToastItem {
  readonly id: number;
  readonly kind: "info" | "success" | "error";
  readonly text: string;
  readonly openUrl?: string | undefined;
  readonly actionLabel?: string | undefined;
  readonly onAction?: (() => void) | undefined;
  readonly onCommit?: (() => void) | undefined;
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

function renderToastLeadingIcon(kind: ToastItem["kind"]) {
  if (kind === "success") return <CheckCircleIcon size={14} />;
  if (kind === "error") return <AlertTriangleIcon size={14} />;
  return <InfoCircleIcon size={14} />;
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
  const remainingRef = useRef(item.durationMs);
  const settledRef = useRef(false);
  const barRef = useRef<HTMLDivElement | null>(null);

  const commitOnce = useCallback(() => {
    if (settledRef.current) return;
    settledRef.current = true;
    item.onCommit?.();
  }, [item]);

  useEffect(() => {
    if (hovered || settledRef.current) return;
    let rafId = 0;
    let lastTs = performance.now();

    const step = (now: number) => {
      const dt = Math.max(0, now - lastTs);
      lastTs = now;
      remainingRef.current = Math.max(0, remainingRef.current - dt);
      const ratio = item.durationMs > 0 ? remainingRef.current / item.durationMs : 0;
      if (barRef.current) {
        barRef.current.style.transform = `scaleX(${ratio.toFixed(4)})`;
      }
      if (remainingRef.current <= 0) {
        commitOnce();
        onDismiss(item.id);
        return;
      }
      rafId = window.requestAnimationFrame(step);
    };

    rafId = window.requestAnimationFrame(step);
    return () => {
      if (rafId !== 0) window.cancelAnimationFrame(rafId);
    };
  }, [commitOnce, hovered, item.durationMs, item.id, onDismiss]);

  const leadingIcon = renderToastLeadingIcon(item.kind);

  return (
    <div
      aria-live={item.kind === "error" ? "assertive" : "polite"}
      className={`ink-toast ${item.kind}`}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      role={item.kind === "error" ? "alert" : "status"}
    >
      <span className="ink-toast-icon">{leadingIcon}</span>
      <span style={{ flex: 1 }}>{item.text}</span>
      {item.actionLabel && item.onAction ? (
        <button
          className="ink-toast-link"
          onClick={() => {
            if (!settledRef.current) {
              settledRef.current = true;
              item.onAction?.();
            }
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
        onClick={() => {
          commitOnce();
          onDismiss(item.id);
        }}
        type="button"
      >
        <CloseIcon size={13} />
      </button>
      <div
        className="ink-toast-progress"
        ref={barRef}
        style={{ transform: "scaleX(1)" }}
      />
    </div>
  );
}
