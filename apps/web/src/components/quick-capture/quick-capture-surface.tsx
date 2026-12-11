import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  Drawer,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerPanel,
  DrawerPopup,
  DrawerTitle,
  Form,
} from "@inkade/ui";
import { CloseIcon, MaximizeIcon } from "@inkade/ui/icons";
import type React from "react";
import { clearQuickCaptureDraft } from "../../features/capture/quick-capture-storage.ts";
import { ComposerSplitButton } from "./composer-split-button.tsx";
import { ComposerCreateMoreToggle, QuickCaptureModeTabs } from "./quick-capture-mode-tabs.tsx";
import type { QuickCaptureCreateIntent, QuickCaptureMode } from "./quick-capture-types.ts";
import type { useDraftCloseGuard } from "./use-draft-close-guard.ts";
import type { QuickCaptureIngest } from "../useQuickCaptureIngest.ts";

type Guard = ReturnType<typeof useDraftCloseGuard>;

interface SurfaceActionsProps {
  readonly ingest: QuickCaptureIngest;
  readonly guard: Guard;
}

function QuickCaptureTopBarActions({ ingest, guard }: SurfaceActionsProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex shrink-0 items-center gap-0.5">
      <Button
        aria-label={t("dialogs.expandToFullDraft")}
        onClick={ingest.handleExpandToFullDraft}
        size="icon-xs"
        title={t("dialogs.expandToFullDraft")}
        type="button"
        variant="ghost"
      >
        <MaximizeIcon />
      </Button>
      <Button
        aria-label={t("common.close")}
        onClick={() => guard.requestClose("explicit")}
        size="icon-xs"
        title={t("common.close")}
        type="button"
        variant="ghost"
      >
        <CloseIcon />
      </Button>
    </div>
  );
}

function QuickCaptureDraftBar({
  ingest,
  guard,
  onOpenChange,
}: SurfaceActionsProps & { readonly onOpenChange: (open: boolean) => void }): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (!guard.draftBarOpen) return null;
  return (
    <div
      className="mx-3.5 mb-1 flex flex-wrap items-center gap-2 rounded-lg border border-warning/35 bg-warning/10 px-2.5 py-2 text-xs"
      data-testid="quick-capture-draft-bar"
      role="status"
    >
      <span className="min-w-0 flex-1 truncate font-medium text-foreground">{t("composer.draftBarTitle")}</span>
      <Button
        onClick={() => {
          guard.setDraftBarOpen(false);
          onOpenChange(false);
        }}
        size="xs"
        type="button"
        variant="secondary"
      >
        {t("composer.keepDraft")}
      </Button>
      <Button
        onClick={() => {
          ingest.form.setValue("title", "", { shouldDirty: true });
          ingest.form.setValue("text", "", { shouldDirty: true });
          ingest.form.setValue("sourceUrl", "", { shouldDirty: true });
          ingest.form.setValue("tagsText", "", { shouldDirty: true });
          ingest.composerRef.current?.setContent("");
          clearQuickCaptureDraft();
          guard.setDraftBarOpen(false);
          onOpenChange(false);
        }}
        size="xs"
        type="button"
        variant="ghost"
      >
        {t("composer.discardDraft")}
      </Button>
      <Button onClick={() => guard.setDraftBarOpen(false)} size="xs" type="button" variant="ghost">
        {t("composer.continueEditing")}
      </Button>
    </div>
  );
}

interface FooterActionsProps extends SurfaceActionsProps {
  readonly createMore: boolean;
  readonly onCreateIntent: (intent: QuickCaptureCreateIntent) => void;
  readonly onToggleCreateMore: (next: boolean) => void;
}

function QuickCaptureFooterActions({
  ingest,
  guard,
  createMore,
  onCreateIntent,
  onToggleCreateMore,
}: FooterActionsProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <>
      <div className="mr-auto flex min-w-0 items-center">
        <ComposerCreateMoreToggle enabled={createMore} onToggle={onToggleCreateMore} />
      </div>
      <Button onClick={() => guard.requestClose("explicit")} size="sm" type="button" variant="ghost">
        {t("common.cancel")}
      </Button>
      <ComposerSplitButton
        disabled={ingest.uploadingImage}
        mode={ingest.watchedMode}
        onExpandFullPage={ingest.handleExpandToFullDraft}
        onSelectIntent={onCreateIntent}
        pending={ingest.submitPending}
      />
    </>
  );
}

export interface QuickCaptureSurfaceProps {
  readonly isMobile: boolean;
  readonly open: boolean;
  readonly ingest: QuickCaptureIngest;
  readonly guard: Guard;
  readonly createMore: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onCreateIntent: (intent: QuickCaptureCreateIntent) => void;
  readonly onSelectMode: (mode: QuickCaptureMode) => void;
  readonly onToggleCreateMore: (next: boolean) => void;
  readonly onKeyDownCapture: (event: React.KeyboardEvent) => void;
  readonly fields: React.ReactNode;
}

/** Shared body for the mobile bottom sheet and the desktop dialog. */
export function QuickCaptureSurface({
  isMobile,
  open,
  ingest,
  guard,
  createMore,
  onOpenChange,
  onCreateIntent,
  onSelectMode,
  onToggleCreateMore,
  onKeyDownCapture,
  fields,
}: QuickCaptureSurfaceProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const modeTabs = <QuickCaptureModeTabs activeMode={ingest.watchedMode} onSelectMode={onSelectMode} />;
  const topBarActions = <QuickCaptureTopBarActions guard={guard} ingest={ingest} />;
  const draftBar = <QuickCaptureDraftBar guard={guard} ingest={ingest} onOpenChange={onOpenChange} />;
  const footerActions = (
    <QuickCaptureFooterActions
      createMore={createMore}
      guard={guard}
      ingest={ingest}
      onCreateIntent={onCreateIntent}
      onToggleCreateMore={onToggleCreateMore}
    />
  );

  if (isMobile) {
    return (
      <Drawer onOpenChange={guard.handleOpenChange} open={open}>
        <DrawerPopup showBar showCloseButton={false}>
          <DrawerHeader className="sr-only">
            <DrawerTitle>{t("dialogs.quickCaptureTitle")}</DrawerTitle>
            <DrawerDescription>{t("dialogs.quickCaptureDesc")}</DrawerDescription>
          </DrawerHeader>
          <form
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
            noValidate
            onKeyDown={ingest.handleFormKeyDown}
            onKeyDownCapture={onKeyDownCapture}
            onSubmit={(e) => void ingest.handleCaptureSubmit(e)}
          >
            <Form {...ingest.form}>
              <div className="flex items-center justify-between gap-2 px-3.5 pt-1 pb-2">
                {modeTabs}
                {topBarActions}
              </div>
              <DrawerPanel className="flex flex-col gap-2.5 pt-0">{fields}</DrawerPanel>
              {draftBar}
              <DrawerFooter>{footerActions}</DrawerFooter>
            </Form>
          </form>
        </DrawerPopup>
      </Drawer>
    );
  }

  return (
    <Dialog onOpenChange={guard.handleOpenChange} open={open}>
      <DialogPopup
        className="sm:top-[12vh] sm:translate-y-0 max-w-[640px] max-h-[80dvh] overflow-hidden p-0"
        data-dropzone-owned="true"
        data-testid="quick-capture-dialog"
        showCloseButton={false}
        style={{
          "--cui-popup-backdrop-background": "rgb(0 0 0 / 0.45)",
          "--cui-popup-backdrop-blur": "2px",
        }}
      >
        <DialogTitle className="sr-only">{t("dialogs.quickCaptureTitle")}</DialogTitle>
        <DialogDescription className="sr-only">{t("dialogs.quickCaptureDesc")}</DialogDescription>
        <form
          className="flex min-h-0 flex-1 flex-col"
          noValidate
          onKeyDown={ingest.handleFormKeyDown}
          onKeyDownCapture={onKeyDownCapture}
          onSubmit={(e) => void ingest.handleCaptureSubmit(e)}
        >
          <Form {...ingest.form}>
            <div className="flex items-center justify-between gap-2 px-4 pt-3 pb-1.5">
              {modeTabs}
              {topBarActions}
            </div>
            <DialogPanel className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto px-4 pt-1 pb-3">{fields}</DialogPanel>
            {draftBar}
            <DialogFooter className="gap-2 px-4 py-2">{footerActions}</DialogFooter>
          </Form>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
