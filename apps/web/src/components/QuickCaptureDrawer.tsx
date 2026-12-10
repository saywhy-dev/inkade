import { type Space } from "@inkade/core";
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
  INKADE_MEDIA_QUERIES,
  Kbd,
} from "@inkade/ui";
import { BoltIcon, CloseIcon, MaximizeIcon, SendIcon } from "@inkade/ui/icons";
import { useNavigate } from "@tanstack/react-router";
import type React from "react";
import { useMediaQuery } from "usehooks-ts";
import { QuickCaptureFormFields } from "./QuickCaptureFormFields.tsx";
import { type QuickCapturePrefill, useQuickCaptureIngest } from "./useQuickCaptureIngest.ts";

export type { QuickCapturePrefill };

export interface QuickCaptureDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly spaces: readonly Space[];
  readonly prefill?: QuickCapturePrefill | null | undefined;
}

function QuickCaptureModeTabs({
  activeTarget,
  onSelectTarget,
}: {
  readonly activeTarget: "daily" | "inbox" | "space";
  readonly onSelectTarget: (target: "daily" | "inbox" | "space") => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const tabs = [
    { id: "daily", label: t("dialogs.appendToDaily") },
    { id: "space", label: t("dialogs.saveToSpace") },
    { id: "inbox", label: t("dialogs.saveToInbox") },
  ] as const;

  return (
    <div className="flex items-center gap-1" role="tablist">
      {tabs.map((tab) => (
        <Button
          aria-selected={activeTarget === tab.id}
          key={tab.id}
          onClick={() => onSelectTarget(tab.id)}
          role="tab"
          size="xs"
          type="button"
          variant={activeTarget === tab.id ? "secondary" : "ghost"}
        >
          {tab.label}
        </Button>
      ))}
    </div>
  );
}

export function QuickCaptureDrawer({
  open,
  onOpenChange,
  spaces,
  prefill = null,
}: QuickCaptureDrawerProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navigate = useNavigate();
  const isMobile = useMediaQuery(INKADE_MEDIA_QUERIES.maxSm);
  const ingest = useQuickCaptureIngest({ open, spaces, prefill, onClose: () => onOpenChange(false) });

  const handleNavigateDoc = (docId: string): void => {
    onOpenChange(false);
    void navigate({ to: "/docs/$docId", params: { docId } });
  };

  const fields = <QuickCaptureFormFields ingest={ingest} onNavigateDoc={handleNavigateDoc} />;
  const submitLabelMap = {
    daily: t("dialogs.writeToDaily"),
    space: t("dialogs.writeToSpaceBtn"),
    inbox: t("dialogs.saveToInboxBtn"),
  } as const;
  const footerActions = (
    <>
      <Button className="mr-auto text-muted-foreground hover:text-foreground" onClick={ingest.handleExpandToFullDraft} size="sm" type="button" variant="ghost">
        <MaximizeIcon className="size-3.5" />
        <span>{t("dialogs.expandToFullDraft")}</span>
      </Button>
      <Button onClick={() => onOpenChange(false)} size="sm" type="button" variant="ghost">{t("common.cancel")}</Button>
      <Button disabled={ingest.uploadingImage} loading={ingest.submitPending} size="sm" type="submit">
        <SendIcon />
        <span>{submitLabelMap[ingest.watchedTarget]}</span>
        <Kbd className="hidden sm:inline-flex">⌘⏎</Kbd>
      </Button>
    </>
  );
  const modeTabs = (
    <QuickCaptureModeTabs activeTarget={ingest.watchedTarget} onSelectTarget={(target) => ingest.form.setValue("target", target)} />
  );

  if (isMobile) {
    return (
      <Drawer onOpenChange={onOpenChange} open={open} position="bottom">
        <DrawerPopup showBar showCloseButton>
          <DrawerHeader>
            <DrawerTitle className="flex items-center gap-2"><BoltIcon className="size-4 text-info-text" />{t("dialogs.quickCaptureTitle")}</DrawerTitle>
            <DrawerDescription className="sr-only">{t("dialogs.quickCaptureDesc")}</DrawerDescription>
          </DrawerHeader>
          <form className="flex min-h-0 flex-1 flex-col overflow-hidden" noValidate onKeyDown={ingest.handleFormKeyDown} onSubmit={(e) => void ingest.handleCaptureSubmit(e)}>
            <Form {...ingest.form}>
              <DrawerPanel className="flex flex-col gap-3">{modeTabs}{fields}</DrawerPanel>
              <DrawerFooter>{footerActions}</DrawerFooter>
            </Form>
          </form>
        </DrawerPopup>
      </Drawer>
    );
  }

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="max-w-xl overflow-hidden p-0" data-dropzone-owned="true" data-testid="quick-capture-dialog" showCloseButton={false}>
        <DialogTitle className="sr-only">{t("dialogs.quickCaptureTitle")}</DialogTitle>
        <DialogDescription className="sr-only">{t("dialogs.quickCaptureDesc")}</DialogDescription>
        <form className="flex min-h-0 flex-1 flex-col" noValidate onKeyDown={ingest.handleFormKeyDown} onSubmit={(e) => void ingest.handleCaptureSubmit(e)}>
          <Form {...ingest.form}>
            <div className="flex items-center justify-between gap-2 border-b border-border/60 px-4 py-2.5">
              {modeTabs}
              <Button aria-label={t("common.close")} onClick={() => onOpenChange(false)} size="icon-xs" type="button" variant="ghost"><CloseIcon /></Button>
            </div>
            <DialogPanel className="flex flex-col gap-3 px-4 py-3">{fields}</DialogPanel>
            <DialogFooter className="border-t border-border/60 px-4 py-2.5">{footerActions}</DialogFooter>
          </Form>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
