"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import { useEffect, useId, useState, type ReactNode } from "react";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPanel,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../control-ui/adapters/inkade-alert-dialog.tsx";
import type { InkadeElementRefOrTarget } from "../lib/overlay-scope-core.tsx";
import { Button } from "../control-ui/adapters/inkade-button.tsx";
import { Input } from "../control-ui/adapters/inkade-input.tsx";

export interface ConfirmActionDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: ReactNode;
  readonly description?: ReactNode | undefined;
  readonly confirmLabel?: string | undefined;
  readonly cancelLabel?: string | undefined;
  readonly pending?: boolean | undefined;
  readonly destructive?: boolean | undefined;
  /**
   * High-risk guard: the user must type this exact text before the confirm button unlocks.
   * Used for permanent workspace / data deletion, never for reversible actions.
   */
  readonly confirmTextMatch?: string | undefined;
  readonly onConfirm: () => void;
  readonly anchor?: InkadeElementRefOrTarget;
  readonly paperSepia?: boolean | undefined;
  readonly testId?: string | undefined;
}

export function ConfirmActionDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel,
  pending = false,
  destructive = false,
  confirmTextMatch,
  onConfirm,
  anchor,
  paperSepia,
  testId,
}: ConfirmActionDialogProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const generatedId = useId();
  const confirmInputId = testId ? `${testId}-confirm-text` : `${generatedId}-confirm-text`;
  const [typedConfirmText, setTypedConfirmText] = useState("");

  useEffect(() => {
    setTypedConfirmText("");
  }, [open, confirmTextMatch]);

  const normalizedConfirmTextMatch = confirmTextMatch?.trim() ?? "";
  const requiresTypedText = normalizedConfirmTextMatch.length > 0;
  const typedTextSatisfied =
    !requiresTypedText || typedConfirmText.trim() === normalizedConfirmTextMatch;

  const handleOpenChange = (nextOpen: boolean): void => {
    if (!nextOpen && pending) return;
    onOpenChange(nextOpen);
  };

  return (
    <AlertDialog onOpenChange={handleOpenChange} open={open}>
      <AlertDialogPopup anchor={anchor} data-testid={testId} paperSepia={paperSepia}>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          {description ? (
            <AlertDialogDescription>{description}</AlertDialogDescription>
          ) : null}
        </AlertDialogHeader>
        {requiresTypedText ? (
          <AlertDialogPanel className="flex flex-col gap-1.5">
            <label
              className="text-xs font-medium text-muted-foreground"
              htmlFor={confirmInputId}
            >
              {t("common.confirmTextLabel", { name: normalizedConfirmTextMatch })}
            </label>
            <Input
              autoComplete="off"
              data-testid={testId ? `${testId}-confirm-text` : undefined}
              id={confirmInputId}
              onChange={(event) => setTypedConfirmText(event.target.value)}
              placeholder={t("common.confirmTextPlaceholder")}
              spellCheck={false}
              value={typedConfirmText}
            />
          </AlertDialogPanel>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogClose render={<Button disabled={pending} variant="outline" />}>
            {cancelLabel ?? t("common.cancel")}
          </AlertDialogClose>
          <Button
            disabled={pending || !typedTextSatisfied}
            loading={pending}
            onClick={onConfirm}
            variant={destructive ? "destructive" : "default"}
          >
            {confirmLabel ?? t("common.confirm")}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
