import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  cn,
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
  InlineCallout,
} from "@inkade/ui";
import { CloseIcon, FileSendIcon, MaximizeIcon, MinimizeIcon } from "@inkade/ui/icons";
import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { refocusComposerAfterReset } from "./quick-capture-commit-helpers.ts";
import {
  ComposerCreateMoreToggle,
  ComposerSplitButton,
  QuickCaptureIntentTabs,
} from "./composer-controls.tsx";
import {
  QuickCaptureDisclosure,
  useQuickCaptureActions,
  useQuickCaptureDraft,
} from "./quick-capture-context.tsx";

function hasExternalFiles(transfer: DataTransfer | null): boolean {
  if (!transfer) return false;
  if (transfer.files && transfer.files.length > 0) return true;
  const types = transfer.types;
  return types ? Array.from(types).includes("Files") : false;
}

export interface DraftCloseGuardOptions {
  readonly open?: boolean | undefined;
  readonly persistDraft?: boolean | undefined;
  readonly busy?: boolean | undefined;
  readonly submitting?: boolean | undefined;
  readonly onDiscard?: (() => void) | undefined;
}

export function useDraftCloseGuard(
  hasDraftContent: boolean,
  onOpenChange: (open: boolean) => void,
  options: DraftCloseGuardOptions = {},
) {
  const { open, persistDraft = true, busy, submitting, onDiscard } = options;
  const isBusy = Boolean(busy || submitting);
  const { t } = useInkadeTranslation();
  const [draftBarOpen, setDraftBarOpen] = useState(false);
  const [prevOpen, setPrevOpen] = useState(open);
  const escapeRef = useRef(false);
  const escapeResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  if (prevOpen !== open) {
    setPrevOpen(open);
    setDraftBarOpen(false);
  }

  const clearEscapeTimer = useCallback(() => {
    if (escapeResetTimerRef.current !== null) {
      clearTimeout(escapeResetTimerRef.current);
      escapeResetTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    clearEscapeTimer();
    escapeRef.current = false;
    setDraftBarOpen(false);
  }, [clearEscapeTimer, open]);

  useEffect(() => () => clearEscapeTimer(), [clearEscapeTimer]);

  const requestClose = useCallback(
    (reason: "escape" | "outside" | "explicit") => {
      if (isBusy) return;
      if (!hasDraftContent) {
        setDraftBarOpen(false);
        onDiscard?.();
        onOpenChange(false);
        return;
      }
      if (!persistDraft) {
        if (reason === "explicit") {
          setDraftBarOpen(false);
          onDiscard?.();
          onOpenChange(false);
          return;
        }
        setDraftBarOpen(true);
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
    [hasDraftContent, isBusy, onDiscard, onOpenChange, persistDraft, t],
  );

  const handleOpenChange = useCallback(
    (next: boolean) => {
      clearEscapeTimer();
      if (next) {
        escapeRef.current = false;
        setDraftBarOpen(false);
        onOpenChange(true);
        return;
      }
      const fromEscape = escapeRef.current;
      escapeRef.current = false;
      requestClose(fromEscape ? "escape" : "outside");
    },
    [clearEscapeTimer, onOpenChange, requestClose],
  );

  const markEscape = useCallback(() => {
    escapeRef.current = true;
    clearEscapeTimer();
    escapeResetTimerRef.current = setTimeout(() => {
      escapeRef.current = false;
      escapeResetTimerRef.current = null;
    }, 0);
  }, [clearEscapeTimer]);

  return {
    busy: isBusy,
    draftBarOpen: (open ?? true) && draftBarOpen && hasDraftContent && !isBusy,
    setDraftBarOpen,
    requestClose,
    handleOpenChange,
    markEscape,
  };
}

type Guard = ReturnType<typeof useDraftCloseGuard>;

export interface DraftDiscardCalloutProps {
  readonly guard: Guard;
  readonly className?: string | undefined;
  readonly testId?: string | undefined;
}

export function DraftDiscardCallout({
  guard,
  className,
  testId = "draft-discard-callout",
}: DraftDiscardCalloutProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (!guard.draftBarOpen) return null;
  return (
    <InlineCallout
      actions={
        <>
          <Button
            data-testid={`${testId}-continue`}
            onClick={() => guard.setDraftBarOpen(false)}
            size="xs"
            type="button"
            variant="ghost"
          >
            {t("composer.continueEditing")}
          </Button>
          <Button
            data-testid={`${testId}-discard`}
            onClick={() => guard.requestClose("explicit")}
            size="xs"
            type="button"
            variant="destructive"
          >
            {t("composer.discardChanges")}
          </Button>
        </>
      }
      className={cn("flex-wrap justify-between px-2.5 py-2", className)}
      role="status"
      testId={testId}
      tone="warning"
    >
      <span className="font-medium text-foreground">{t("composer.unsavedChangesTitle")}</span>
    </InlineCallout>
  );
}

function QuickCaptureTopBarActions({
  guard,
  showExpand,
}: {
  readonly guard: Guard;
  readonly showExpand: boolean;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const draft = useQuickCaptureDraft();
  const actions = useQuickCaptureActions();
  const expandLabel = draft.expanded ? t("composer.collapseModal") : t("composer.expandModal");

  return (
    <div className="flex shrink-0 items-center gap-0.5">
      {showExpand ? (
        <Button
          aria-label={expandLabel}
          data-expanded={draft.expanded ? "true" : "false"}
          data-testid="quick-capture-expand-toggle"
          onClick={actions.toggleExpanded}
          size="icon-xs"
          title={expandLabel}
          type="button"
          variant="ghost"
        >
          {draft.expanded ? <MinimizeIcon /> : <MaximizeIcon />}
        </Button>
      ) : null}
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
  guard,
  onOpenChange,
}: {
  readonly guard: Guard;
  readonly onOpenChange: (open: boolean) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const actions = useQuickCaptureActions();
  return (
    <QuickCaptureDisclosure open={guard.draftBarOpen}>
      <InlineCallout
        actions={
          <>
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
                actions.discardDraft();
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
          </>
        }
        className="mx-4 mb-1 flex-wrap justify-between px-2.5 py-2"
        role="status"
        testId="quick-capture-draft-bar"
        tone="warning"
      >
        <span className="font-medium text-foreground">{t("composer.draftBarTitle")}</span>
      </InlineCallout>
    </QuickCaptureDisclosure>
  );
}

function QuickCaptureSwitchConfirmBar(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const draft = useQuickCaptureDraft();
  const actions = useQuickCaptureActions();
  const pending = draft.pendingCaptureSwitch;
  let warningText = t("composer.modeSwitchWarningFields");
  if (pending?.reason === "attachments") warningText = t("composer.modeSwitchWarningAttachments");
  else if (pending?.reason === "dailyTodo") warningText = t("composer.modeSwitchWarningDailyTodo");
  return (
    <QuickCaptureDisclosure open={pending !== null}>
      <InlineCallout
        actions={
          <>
            <Button
              data-testid="quick-capture-mode-switch-confirm"
              onClick={actions.confirmCaptureSwitch}
              size="xs"
              type="button"
              variant="secondary"
            >
              {t("composer.modeSwitchProceed")}
            </Button>
            <Button
              data-testid="quick-capture-mode-switch-cancel"
              onClick={actions.cancelCaptureSwitch}
              size="xs"
              type="button"
              variant="ghost"
            >
              {t("common.cancel")}
            </Button>
          </>
        }
        className="mx-4 mb-1 flex-wrap justify-between px-2.5 py-2"
        role="status"
        testId="quick-capture-mode-switch-bar"
        title={<span className="text-foreground">{t("composer.modeSwitchWarningTitle")}</span>}
        tone="warning"
      >
        <span className="text-muted-foreground">{warningText}</span>
      </InlineCallout>
    </QuickCaptureDisclosure>
  );
}

function QuickCaptureFooterActions({ guard }: { readonly guard: Guard }): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <>
      <div className="mr-auto flex min-w-0 items-center">
        <ComposerCreateMoreToggle />
      </div>
      <Button onClick={() => guard.requestClose("explicit")} size="sm" type="button" variant="ghost">
        {t("common.cancel")}
      </Button>
      <ComposerSplitButton />
    </>
  );
}

function DropFilesHintOverlay({ visible }: { readonly visible: boolean }): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (!visible) return null;
  return (
    <div
      className="pointer-events-none absolute inset-2 z-20 flex flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-dashed border-primary/70 bg-background/90 backdrop-blur-xs transition-opacity duration-[var(--duration-quick)]"
      data-testid="quick-capture-drop-overlay"
    >
      <FileSendIcon className="size-6 text-primary" />
      <span className="text-xs font-medium text-foreground">{t("composer.dropFilesHint")}</span>
    </div>
  );
}

export interface QuickCaptureSurfaceProps {
  readonly isMobile: boolean;
  readonly open: boolean;
  readonly guard: Guard;
  readonly onOpenChange: (open: boolean) => void;
  readonly onKeyDownCapture: (event: React.KeyboardEvent) => void;
  readonly fields: React.ReactNode;
}

function useQuickCaptureDropAndPaste(actions: ReturnType<typeof useQuickCaptureActions>) {
  const dragDepthRef = useRef(0);

  return {
    noValidate: true as const,
    onDragEnter: (event: React.DragEvent<HTMLFormElement>) => {
      if (!hasExternalFiles(event.dataTransfer)) return;
      event.preventDefault();
      dragDepthRef.current += 1;
      actions.setIsDraggingFiles(true);
    },
    onDragOver: (event: React.DragEvent<HTMLFormElement>) => {
      if (!hasExternalFiles(event.dataTransfer)) return;
      event.preventDefault();
    },
    onDragLeave: (event: React.DragEvent<HTMLFormElement>) => {
      if (!hasExternalFiles(event.dataTransfer)) return;
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) actions.setIsDraggingFiles(false);
    },
    onDrop: (event: React.DragEvent<HTMLFormElement>) => {
      if (!hasExternalFiles(event.dataTransfer)) return;
      event.preventDefault();
      dragDepthRef.current = 0;
      actions.setIsDraggingFiles(false);
      const files = [...(event.dataTransfer?.files ?? [])];
      if (files.length > 0) void actions.uploadFiles(files);
    },
    onPaste: (event: React.ClipboardEvent<HTMLFormElement>) => {
      const pastedFiles = [...(event.clipboardData?.files ?? [])];
      if (pastedFiles.length === 0 || event.defaultPrevented) return;
      event.preventDefault();
      void actions.uploadFiles(pastedFiles);
    },
  };
}

/** Shared body for the mobile bottom sheet and the desktop dialog with full-surface drop & paste. */
export function QuickCaptureSurface({
  isMobile,
  open,
  guard,
  onOpenChange,
  onKeyDownCapture,
  fields,
}: QuickCaptureSurfaceProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const draft = useQuickCaptureDraft();
  const actions = useQuickCaptureActions();
  const expanded = !isMobile && draft.expanded;
  const dropAndPasteProps = useQuickCaptureDropAndPaste(actions);
  const prevOpenForFocusRef = useRef(false);

  useEffect(() => {
    const justOpened = open && !prevOpenForFocusRef.current;
    prevOpenForFocusRef.current = open;
    if (!justOpened) return;
    let cancelled = false;
    const targetIntent = draft.intent;
    const targetDestination = draft.destination;
    const timer = window.setTimeout(() => {
      if (cancelled) return;
      refocusComposerAfterReset(
        targetIntent,
        targetDestination,
        actions.titleInputRef,
        actions.composerRef,
      );
    }, 30);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [actions.composerRef, actions.titleInputRef, draft.destination, draft.intent, open]);

  const formProps = {
    ...dropAndPasteProps,
    onKeyDown: actions.handleFormKeyDown,
    onKeyDownCapture,
    onSubmit: (e: React.FormEvent) => void actions.handleCaptureSubmit(e),
  };

  if (isMobile) {
    return (
      <Drawer onOpenChange={guard.handleOpenChange} open={open}>
        <DrawerPopup data-dropzone-owned="true" showBar showCloseButton={false}>
          <DrawerHeader className="sr-only">
            <DrawerTitle>{t("dialogs.quickCaptureTitle")}</DrawerTitle>
            <DrawerDescription>{t("dialogs.quickCaptureDesc")}</DrawerDescription>
          </DrawerHeader>
          <form className="relative flex min-h-0 flex-1 flex-col gap-0 overflow-hidden" {...formProps}>
            <DropFilesHintOverlay visible={draft.isDraggingFiles} />
            <Form {...draft.form}>
              <div className="flex items-center justify-between gap-2 px-3.5 pt-2 pb-2">
                <QuickCaptureIntentTabs />
                <QuickCaptureTopBarActions guard={guard} showExpand={false} />
              </div>
              <DrawerPanel className="flex flex-col pt-1 pb-3">
                <div className="flex flex-col gap-2.5" data-testid="quick-capture-composer-body">
                  {fields}
                </div>
              </DrawerPanel>
              <QuickCaptureSwitchConfirmBar />
              <QuickCaptureDraftBar guard={guard} onOpenChange={onOpenChange} />
              <DrawerFooter><QuickCaptureFooterActions guard={guard} /></DrawerFooter>
            </Form>
          </form>
        </DrawerPopup>
      </Drawer>
    );
  }

  return (
    <Dialog onOpenChange={guard.handleOpenChange} open={open}>
      <DialogPopup
        className={cn(
          "sm:translate-y-0 overflow-hidden p-0 transition-[max-width,top,height] duration-[var(--duration-slow)] ease-[var(--ease-emphasized)] motion-reduce:transition-none",
          expanded
            ? "sm:top-[6vh] max-w-[820px] h-[88dvh] max-h-[88dvh]"
            : "sm:top-[12vh] max-w-[680px] max-h-[80dvh]",
        )}
        data-dropzone-owned="true"
        data-expanded={expanded ? "true" : "false"}
        data-testid="quick-capture-dialog"
        showCloseButton={false}
        style={{
          "--cui-popup-backdrop-background": "rgb(0 0 0 / 0.45)",
          "--cui-popup-backdrop-blur": "2px",
        }}
      >
        <DialogTitle className="sr-only">{t("dialogs.quickCaptureTitle")}</DialogTitle>
        <DialogDescription className="sr-only">{t("dialogs.quickCaptureDesc")}</DialogDescription>
        <form className="relative flex min-h-0 flex-1 flex-col gap-0" {...formProps}>
          <DropFilesHintOverlay visible={draft.isDraggingFiles} />
          <Form {...draft.form}>
            <div className="flex items-center justify-between gap-2 px-4 pt-3 pb-2">
              <QuickCaptureIntentTabs />
              <QuickCaptureTopBarActions guard={guard} showExpand />
            </div>
            <DialogPanel
              className="my-0 flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pt-1 pb-3"
              padding="none"
            >
              <div
                className={cn("flex flex-col gap-2.5", expanded && "min-h-0 flex-1")}
                data-testid="quick-capture-composer-body"
              >
                {fields}
              </div>
            </DialogPanel>
            <QuickCaptureSwitchConfirmBar />
            <QuickCaptureDraftBar guard={guard} onOpenChange={onOpenChange} />
            <DialogFooter className="gap-2 px-4 py-2">
              <QuickCaptureFooterActions guard={guard} />
            </DialogFooter>
          </Form>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
