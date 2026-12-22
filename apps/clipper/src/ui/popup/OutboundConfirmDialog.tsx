import { useInkadeTranslation } from "@inkade/i18n";
import { SendIcon, ShieldCheckIcon } from "@inkade/ui/icons";
import {
  Badge,
  Button,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "@inkade/ui/primitives";
import type React from "react";

export interface OutboundConfirmPayload {
  readonly actionLabel: string;
  readonly recipient: string;
  readonly targetUrl?: string | undefined;
  readonly scopeSummary: string;
  readonly warningText?: string | undefined;
}

export interface OutboundConfirmDialogProps {
  readonly open: boolean;
  readonly busy?: boolean | undefined;
  readonly payload: OutboundConfirmPayload | null;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

/**
 * Shared confirmation gate for outbound dispatches (`dispatch-ade`, AI calls) and server-side
 * URL fetches (`ingest-url`). Reused by OptionsSystemSection and S5.4 Side Panel handoff.
 */
export function OutboundConfirmDialog({
  open,
  busy = false,
  payload,
  onConfirm,
  onCancel,
}: OutboundConfirmDialogProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <Dialog
      onOpenChange={(next) => {
        if (!next && !busy) onCancel();
      }}
      open={open}
    >
      <DialogPopup className="max-w-md" data-testid="outbound-confirm-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShieldCheckIcon className="size-4 text-warning" />
            <span>{t("clipper.offlineConfirmDialogTitle")}</span>
          </DialogTitle>
          <DialogDescription>{t("clipper.offlineConfirmDialogDesc")}</DialogDescription>
        </DialogHeader>

        {payload ? (
          <DialogPanel className="flex flex-col gap-2.5 text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge size="sm" variant="warning">
                {payload.actionLabel}
              </Badge>
            </div>
            <div className="flex flex-col gap-1 rounded-md border border-border bg-muted/40 p-2.5">
              <span className="text-[11px] font-medium text-muted-foreground">
                {t("clipper.offlineConfirmRecipientLabel")}
              </span>
              <strong className="break-words text-foreground">{payload.recipient}</strong>
            </div>
            {payload.targetUrl ? (
              <div className="flex flex-col gap-1 rounded-md border border-border bg-muted/40 p-2.5">
                <span className="text-[11px] font-medium text-muted-foreground">
                  {t("clipper.offlineConfirmTargetLabel")}
                </span>
                <code className="break-all font-mono text-[11px] text-foreground">
                  {payload.targetUrl}
                </code>
              </div>
            ) : null}
            <div className="flex flex-col gap-1 rounded-md border border-border bg-muted/40 p-2.5">
              <span className="text-[11px] font-medium text-muted-foreground">
                {t("clipper.offlineConfirmScopeLabel")}
              </span>
              <span className="text-foreground">{payload.scopeSummary}</span>
            </div>
            {payload.warningText ? (
              <p className="m-0 text-[11px] text-muted-foreground">{payload.warningText}</p>
            ) : null}
          </DialogPanel>
        ) : null}

        <DialogFooter className="flex items-center justify-end gap-2">
          <Button disabled={busy} onClick={onCancel} size="sm" type="button" variant="ghost">
            {t("common.cancel")}
          </Button>
          <Button
            data-testid="outbound-confirm-submit"
            disabled={busy || !payload}
            onClick={onConfirm}
            size="sm"
            type="button"
          >
            <SendIcon className="size-3.5" />
            <span>{t("clipper.offlineConfirmSubmitBtn")}</span>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
