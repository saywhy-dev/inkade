import type { Space } from "@inkade/core";
import { INKADE_MEDIA_QUERIES } from "@inkade/ui";
import { useNavigate } from "@tanstack/react-router";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useMediaQuery } from "usehooks-ts";
import { QuickCaptureFormFields } from "./QuickCaptureFormFields.tsx";
import { QuickCaptureProvider } from "./quick-capture/quick-capture-context.tsx";
import { QuickCaptureSurface, useDraftCloseGuard } from "./quick-capture/quick-capture-surface.tsx";
import type { QuickCaptureContextValue, QuickCaptureMode } from "./quick-capture/quick-capture-types.ts";
import {
  type QuickCapturePrefill,
  useQuickCaptureIngest,
} from "./useQuickCaptureIngest.ts";

export type { QuickCapturePrefill, QuickCaptureMode };

export interface QuickCaptureDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly spaces: readonly Space[];
  readonly prefill?: QuickCapturePrefill | null | undefined;
}

export function QuickCaptureDrawer({
  open,
  onOpenChange,
  spaces,
  prefill = null,
}: QuickCaptureDrawerProps): React.ReactElement {
  const navigate = useNavigate();
  const isMobile = useMediaQuery(INKADE_MEDIA_QUERIES.maxSm);
  const createMoreRef = useRef(false);
  const [createMore, setCreateMore] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const ingestRef = useRef<QuickCaptureContextValue | null>(null);

  useEffect(() => {
    if (!open) setExpanded(false);
  }, [open]);

  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (!next) {
        setExpanded(false);
        ingestRef.current?.actions.cancelModeSwitch();
        if (!ingestRef.current?.draft.hasDraftContent) {
          ingestRef.current?.actions.clearAttachments();
        }
      }
      onOpenChange(next);
    },
    [onOpenChange],
  );

  const effectiveExpanded = !isMobile && expanded;
  const handleToggleExpanded = useCallback(() => {
    if (isMobile) return;
    setExpanded((prev) => !prev);
  }, [isMobile]);

  const handleToggleCreateMore = (next: boolean): void => {
    createMoreRef.current = next;
    setCreateMore(next);
  };

  const ingest = useQuickCaptureIngest({
    open,
    spaces,
    prefill,
    expanded: effectiveExpanded,
    onToggleExpanded: handleToggleExpanded,
    createMore,
    onToggleCreateMore: handleToggleCreateMore,
    onClose: () => {
      if (ingestRef.current?.actions.consumeExpandInFlight()) {
        handleOpenChange(false);
        return;
      }
      // `Create more` keeps the composer mounted, clears the draft, and restores focus.
      if (createMoreRef.current) {
        ingestRef.current?.actions.resetAfterCreate();
        return;
      }
      handleOpenChange(false);
    },
  });

  useLayoutEffect(() => {
    ingestRef.current = ingest;
  }, [ingest]);

  const handleDiscardOnClose = useCallback(() => {
    ingestRef.current?.actions.clearAttachments();
    ingestRef.current?.actions.cancelModeSwitch();
  }, []);

  const guard = useDraftCloseGuard(ingest.draft.hasDraftContent, handleOpenChange, {
    open,
    onDiscard: handleDiscardOnClose,
  });

  const handleNavigateDoc = (docId: string): void => {
    handleOpenChange(false);
    void navigate({ to: "/docs/$docId", params: { docId } });
  };

  const handleKeyDownCapture = (event: React.KeyboardEvent): void => {
    if (event.key === "Escape") guard.markEscape();
  };

  return (
    <QuickCaptureProvider value={ingest}>
      <QuickCaptureSurface
        fields={<QuickCaptureFormFields onNavigateDoc={handleNavigateDoc} />}
        guard={guard}
        isMobile={isMobile}
        onKeyDownCapture={handleKeyDownCapture}
        onOpenChange={handleOpenChange}
        open={open}
      />
    </QuickCaptureProvider>
  );
}
