import type { Space } from "@inkade/core";
import { INKADE_MEDIA_QUERIES } from "@inkade/ui";
import { useNavigate } from "@tanstack/react-router";
import type React from "react";
import { useLayoutEffect, useRef, useState } from "react";
import { useMediaQuery } from "usehooks-ts";
import { QuickCaptureFormFields } from "./QuickCaptureFormFields.tsx";
import { QuickCaptureSurface } from "./quick-capture/quick-capture-surface.tsx";
import type { QuickCaptureCreateIntent, QuickCaptureMode } from "./quick-capture/quick-capture-types.ts";
import { useDraftCloseGuard } from "./quick-capture/use-draft-close-guard.ts";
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
  const ingestRef = useRef<ReturnType<typeof useQuickCaptureIngest> | null>(null);

  const ingest = useQuickCaptureIngest({
    open,
    spaces,
    prefill,
    onClose: () => {
      if (ingestRef.current?.consumeExpandInFlight()) {
        onOpenChange(false);
        return;
      }
      // `Create more` keeps the composer mounted, clears the draft, and restores focus.
      if (createMoreRef.current) {
        ingestRef.current?.resetAfterCreate();
        return;
      }
      onOpenChange(false);
    },
  });
  useLayoutEffect(() => {
    ingestRef.current = ingest;
  }, [ingest]);
  const guard = useDraftCloseGuard(ingest, onOpenChange);

  const handleNavigateDoc = (docId: string): void => {
    onOpenChange(false);
    void navigate({ to: "/docs/$docId", params: { docId } });
  };

  const handleSelectMode = (mode: QuickCaptureMode): void => {
    // Draft preservation: only the destination changes; title/body/tags/URL stay untouched.
    ingest.form.setValue("mode", mode, { shouldDirty: true });
  };

  const handleToggleCreateMore = (next: boolean): void => {
    createMoreRef.current = next;
    setCreateMore(next);
  };

  const handleCreateIntent = (intent: QuickCaptureCreateIntent): void => {
    void ingest.handleCreateIntent(intent);
  };

  const handleKeyDownCapture = (event: React.KeyboardEvent): void => {
    if (event.key === "Escape") guard.markEscape();
  };

  return (
    <QuickCaptureSurface
      createMore={createMore}
      fields={<QuickCaptureFormFields ingest={ingest} onNavigateDoc={handleNavigateDoc} />}
      guard={guard}
      ingest={ingest}
      isMobile={isMobile}
      onCreateIntent={handleCreateIntent}
      onKeyDownCapture={handleKeyDownCapture}
      onOpenChange={onOpenChange}
      onSelectMode={handleSelectMode}
      onToggleCreateMore={handleToggleCreateMore}
      open={open}
    />
  );
}
