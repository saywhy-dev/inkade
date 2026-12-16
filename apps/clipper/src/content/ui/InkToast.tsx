import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangleIcon, CheckCircleIcon, CloseIcon, InfoCircleIcon } from "../page-ui-icons.tsx";

export interface InkToastItem {
  readonly id: number;
  readonly kind: "info" | "success" | "error";
  readonly text: string;
  readonly openUrl?: string | undefined;
  readonly actionLabel?: string | undefined;
  readonly onAction?: (() => void) | undefined;
  readonly onCommit?: (() => void) | undefined;
  readonly durationMs: number;
}

function renderToastLeadingIcon(kind: InkToastItem["kind"]) {
  if (kind === "success") return <CheckCircleIcon size={14} />;
  if (kind === "error") return <AlertTriangleIcon size={14} />;
  return <InfoCircleIcon size={14} />;
}

/**
 * Lightweight Shadow DOM toast primitive driven by `PAGE_UI_TOKENS`, including
 * pause-on-hover progress bar, optional open link, and undo/action callback.
 */
export function InkToast({
  item,
  onDismiss,
  openLabel,
  closeLabel,
}: {
  readonly item: InkToastItem;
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
      <span className="ink-toast-text">{item.text}</span>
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
      <div className="ink-toast-progress" ref={barRef} />
    </div>
  );
}
