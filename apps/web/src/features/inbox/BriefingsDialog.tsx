import { useInkadeTranslation } from "@inkade/i18n";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "@inkade/ui";
import type React from "react";
import { BriefingsPanel } from "./BriefingsPanel.tsx";

export interface BriefingsDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

export function BriefingsDialog({ open, onOpenChange }: BriefingsDialogProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="max-w-4xl">
        <DialogHeader>
          <DialogTitle>{t("briefings.sectionTitle")}</DialogTitle>
          <DialogDescription>{t("briefings.sectionDesc")}</DialogDescription>
        </DialogHeader>
        <DialogPanel className="max-h-[70vh] overflow-y-auto">
          <BriefingsPanel embedded />
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
