import { type Space } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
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
import { BoltIcon } from "@solar-icons/react/linear/bolt";
import { PlaneIcon } from "@solar-icons/react/linear/plane";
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

export function QuickCaptureDrawer({
  open,
  onOpenChange,
  spaces,
  prefill = null,
}: QuickCaptureDrawerProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navigate = useNavigate();
  const isMobile = useMediaQuery(INKADE_MEDIA_QUERIES.maxSm);
  const ingest = useQuickCaptureIngest({
    open,
    spaces,
    prefill,
    onClose: () => onOpenChange(false),
  });

  const handleNavigateDoc = (docId: string) => {
    onOpenChange(false);
    void navigate({ to: "/docs/$docId", params: { docId } });
  };

  const fields = <QuickCaptureFormFields ingest={ingest} onNavigateDoc={handleNavigateDoc} />;
  const submitLabelMap = {
    daily: t("dialogs.writeToDaily"),
    space: t("dialogs.writeToSpaceBtn"),
    inbox: t("dialogs.saveToInboxBtn"),
  } as const;
  const submitLabel = submitLabelMap[ingest.watchedTarget];
  const footerActions = (
    <>
      <Button
        className="mr-auto"
        onClick={ingest.handleExpandToFullDraft}
        type="button"
        variant="ghost"
      >
        <span>{t("dialogs.expandToFullDraft")}</span>
      </Button>
      <Button onClick={() => onOpenChange(false)} type="button" variant="outline">
        {t("common.cancel")}
      </Button>
      <Button disabled={ingest.uploadingImage} loading={ingest.submitPending} type="submit">
        <PlaneIcon />
        <span>{submitLabel}</span>
        <Kbd className="hidden sm:inline-flex">⌘⏎</Kbd>
      </Button>
    </>
  );

  if (isMobile) {
    return (
      <Drawer onOpenChange={onOpenChange} open={open} position="bottom">
        <DrawerPopup showBar showCloseButton>
          <DrawerHeader>
            <DrawerTitle className="flex items-center gap-2">
              <BoltIcon className="size-4 text-info-text" />
              {t("dialogs.quickCaptureTitle")}
            </DrawerTitle>
            <DrawerDescription>{t("dialogs.quickCaptureDesc")}</DrawerDescription>
          </DrawerHeader>
          <form className="flex min-h-0 flex-1 flex-col overflow-hidden" noValidate onKeyDown={ingest.handleFormKeyDown} onSubmit={(e) => void ingest.handleCaptureSubmit(e)}>
            <Form {...ingest.form}>
              <DrawerPanel className="flex flex-col gap-4">{fields}</DrawerPanel>
              <DrawerFooter>{footerActions}</DrawerFooter>
            </Form>
          </form>
        </DrawerPopup>
      </Drawer>
    );
  }

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="max-w-xl" data-testid="quick-capture-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <BoltIcon className="size-4 text-info-text" />
            {t("dialogs.quickCaptureTitle")}
          </DialogTitle>
          <DialogDescription>{t("dialogs.quickCaptureDesc")}</DialogDescription>
        </DialogHeader>
        <form className="flex min-h-0 flex-1 flex-col" noValidate onKeyDown={ingest.handleFormKeyDown} onSubmit={(e) => void ingest.handleCaptureSubmit(e)}>
          <Form {...ingest.form}>
            <DialogPanel className="flex flex-col gap-4">{fields}</DialogPanel>
            <DialogFooter>{footerActions}</DialogFooter>
          </Form>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
