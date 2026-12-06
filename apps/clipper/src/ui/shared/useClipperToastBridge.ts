import { useInkadeTranslation } from "@inkade/i18n";
import { toastManager } from "@inkade/ui/primitives";
import { useEffect, useRef } from "react";
import type { ClipperUiStatus } from "./clipper-ui-helpers.ts";

/**
 * Bridges Zustand-stored Clipper status messages into Control UI's auto-dismissing
 * `<ToastProvider>` so Popup and SidePanel share Options & Web's bottom-right toast UX.
 */
export function useClipperToastBridge(options: {
  readonly status: ClipperUiStatus | null;
  readonly onClear: () => void;
  readonly onOpenDoc?: ((docId: string) => void) | undefined;
}) {
  const { status, onClear, onOpenDoc } = options;
  const { t } = useInkadeTranslation();
  const lastToastIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!status) return;
    if (lastToastIdRef.current) {
      toastManager.close(lastToastIdRef.current);
      lastToastIdRef.current = null;
    }
    const targetDocId = status.docId;
    const isError = status.kind === "error";
    lastToastIdRef.current = toastManager.add({
      title: status.text,
      type: isError ? "error" : "success",
      timeout: isError ? 5000 : targetDocId ? 5500 : 2800,
      ...(targetDocId && onOpenDoc
        ? {
            actionProps: {
              children: t("clipper.openInInkade"),
              onClick: () => onOpenDoc(targetDocId),
            },
          }
        : {}),
    });
    onClear();
  }, [onClear, onOpenDoc, status, t]);
}
