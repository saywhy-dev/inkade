import { useInkadeTranslation } from "@inkade/i18n";
import { toastManager } from "@inkade/ui/primitives";
import { useEffect, useRef, useState } from "react";
import type { ClipperUiStatus } from "./clipper-ui-helpers.ts";

/**
 * Bridges Zustand-stored Clipper status messages into Control UI's auto-dismissing
 * `<ToastProvider>` so Popup and SidePanel share Options & Web's toast UX.
 */
export function useClipperToastBridge(options: {
  readonly status: ClipperUiStatus | null;
  readonly onClear?: (() => void) | undefined;
  readonly onOpenDoc?: ((docId: string) => void) | undefined;
}): { readonly toastActive: boolean } {
  const { status, onClear, onOpenDoc } = options;
  const { t } = useInkadeTranslation();
  const lastToastIdRef = useRef<string | null>(null);
  const lastHandledStatusRef = useRef<ClipperUiStatus | null>(null);
  const [toastActive, setToastActive] = useState(false);

  useEffect(() => {
    if (!status) {
      lastHandledStatusRef.current = null;
      return;
    }
    if (lastHandledStatusRef.current === status) return;
    lastHandledStatusRef.current = status;
    if (lastToastIdRef.current) {
      toastManager.close(lastToastIdRef.current);
      lastToastIdRef.current = null;
    }
    const targetDocId = status.docId;
    const isError = status.kind === "error";
    let timeout = 2800;
    if (isError) timeout = 5000;
    else if (targetDocId) timeout = 5500;
    setToastActive(true);
    let createdId = "";
    createdId = toastManager.add({
      title: status.text,
      type: isError ? "error" : "success",
      timeout,
      onClose: () => {
        if (lastToastIdRef.current === createdId) {
          lastToastIdRef.current = null;
          setToastActive(false);
        }
      },
      ...(targetDocId && onOpenDoc
        ? {
            actionProps: {
              children: t("clipper.openInInkade"),
              onClick: () => onOpenDoc(targetDocId),
            },
          }
        : {}),
    });
    lastToastIdRef.current = createdId;
    onClear?.();
  }, [onClear, onOpenDoc, status, t]);

  return { toastActive };
}
