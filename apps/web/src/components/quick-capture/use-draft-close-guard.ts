import { useInkadeTranslation } from "@inkade/i18n";
import { useCallback, useRef, useState } from "react";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import type { QuickCaptureIngest } from "../useQuickCaptureIngest.ts";

/**
 * Close semantics for the composer: `Esc` / explicit close keep the auto-persisted draft, only an
 * accidental backdrop click asks before discarding, so nobody gets trapped behind a confirmation.
 */
export function useDraftCloseGuard(ingest: QuickCaptureIngest, onOpenChange: (open: boolean) => void) {
  const { t } = useInkadeTranslation();
  const [draftBarOpen, setDraftBarOpen] = useState(false);
  const escapeRef = useRef(false);

  const requestClose = useCallback(
    (reason: "escape" | "outside" | "explicit") => {
      if (!ingest.hasDraftContent) {
        setDraftBarOpen(false);
        onOpenChange(false);
        return;
      }
      if (reason === "outside") {
        setDraftBarOpen(true);
        return;
      }
      setDraftBarOpen(false);
      inkadeNotifier.success(t("composer.draftKept"));
      onOpenChange(false);
    },
    [ingest.hasDraftContent, onOpenChange, t],
  );

  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (next) {
        setDraftBarOpen(false);
        onOpenChange(true);
        return;
      }
      const fromEscape = escapeRef.current;
      escapeRef.current = false;
      requestClose(fromEscape ? "escape" : "outside");
    },
    [onOpenChange, requestClose],
  );

  const markEscape = useCallback(() => {
    escapeRef.current = true;
  }, []);

  return { draftBarOpen, setDraftBarOpen, requestClose, handleOpenChange, markEscape };
}
