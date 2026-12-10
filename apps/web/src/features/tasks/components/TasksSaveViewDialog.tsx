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
  Input,
} from "@inkade/ui";
import type React from "react";
import { useEffect, useState } from "react";

export interface TasksSaveViewDialogProps {
  readonly open: boolean;
  readonly pending: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSave: (name: string) => void;
}

/** Minimal Linear-style "Save view" naming sheet opened from the active-filter chips bar. */
export function TasksSaveViewDialog({
  open,
  pending,
  onOpenChange,
  onSave,
}: TasksSaveViewDialogProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [name, setName] = useState("");

  useEffect(() => {
    if (open) setName("");
  }, [open]);

  const commit = (): void => {
    const trimmed = name.trim();
    if (!trimmed) return;
    onSave(trimmed);
  };

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{t("common.filterSaveAsView")}</DialogTitle>
          <DialogDescription>{t("tasks.savedViewNameDesc")}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <Input
            aria-label={t("tasks.savedViewNameLabel")}
            autoFocus
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                commit();
              }
            }}
            placeholder={t("tasks.savedViewNamePlaceholder")}
            size="sm"
            value={name}
          />
        </DialogPanel>
        <DialogFooter>
          <Button onClick={() => onOpenChange(false)} size="sm" variant="ghost">
            {t("common.cancel")}
          </Button>
          <Button disabled={name.trim().length === 0} loading={pending} onClick={commit} size="sm">
            {t("common.save")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
