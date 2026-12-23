import { useInkadeTranslation } from "@inkade/i18n";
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
  ScrollArea,
  SegmentedControl,
  SegmentedControlItem,
} from "@inkade/ui/primitives";
import type React from "react";
import type { TemplateDiffSummary } from "../../core/templates/diff.ts";

export interface TemplateDiffDialogProps {
  readonly open: boolean;
  readonly busy?: boolean | undefined;
  readonly destructive?: boolean | undefined;
  readonly title: string;
  readonly description: string;
  readonly confirmLabel: string;
  readonly diff: TemplateDiffSummary | null;
  readonly importStrategy?: "merge" | "replace" | undefined;
  readonly onImportStrategyChange?: ((strategy: "merge" | "replace") => void) | undefined;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

/**
 * Shared confirmation gate displaying a structural template diff before any destructive or
 * overwriting action (import merge/replace, reset built-ins, cloud push/pull).
 */
export function TemplateDiffDialog({
  open,
  busy = false,
  destructive = false,
  title,
  description,
  confirmLabel,
  diff,
  importStrategy,
  onImportStrategyChange,
  onConfirm,
  onCancel,
}: TemplateDiffDialogProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <Dialog
      onOpenChange={(next) => {
        if (!next && !busy) onCancel();
      }}
      open={open}
    >
      <DialogPopup className="max-w-lg" data-testid="template-diff-dialog">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>

        <DialogPanel className="flex flex-col gap-3 text-xs">
          {importStrategy && onImportStrategyChange ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium text-muted-foreground">
                {t("clipper.templateDiffStrategyLabel")}
              </span>
              <SegmentedControl size="sm">
                <SegmentedControlItem
                  onClick={() => onImportStrategyChange("merge")}
                  pressed={importStrategy === "merge"}
                >
                  {t("clipper.templateImportMergeBtn")}
                </SegmentedControlItem>
                <SegmentedControlItem
                  onClick={() => onImportStrategyChange("replace")}
                  pressed={importStrategy === "replace"}
                >
                  {t("clipper.templateImportReplaceBtn")}
                </SegmentedControlItem>
              </SegmentedControl>
            </div>
          ) : null}

          {diff ? (
            <>
              <div className="flex flex-wrap items-center gap-1.5" data-testid="template-diff-counts">
                <Badge className="tabular-nums" size="sm" variant="success">
                  {t("clipper.templateDiffAdded", { count: diff.added.length })}
                </Badge>
                <Badge className="tabular-nums" size="sm" variant="warning">
                  {t("clipper.templateDiffModified", { count: diff.modified.length })}
                </Badge>
                <Badge className="tabular-nums" size="sm" variant="destructive">
                  {t("clipper.templateDiffRemoved", { count: diff.removed.length })}
                </Badge>
                <Badge className="tabular-nums" size="sm" variant="outline">
                  {t("clipper.templateDiffUnchanged", { count: diff.unchangedCount })}
                </Badge>
              </div>

              {diff.hasChanges ? (
                <ScrollArea
                  className="h-auto w-full rounded-md border border-border bg-muted/20"
                  contentClassName="flex flex-col gap-1.5 p-2.5"
                  lockAxis="x"
                  maxHeight="14rem"
                  overscrollContain
                >
                  {diff.added.map((tpl) => (
                    <div
                      className="flex items-center justify-between gap-2 rounded bg-background/80 px-2 py-1"
                      key={`add:${tpl.id}`}
                    >
                      <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                        {`+ ${tpl.name}`}
                      </span>
                      <code className="shrink-0 font-mono text-[10px] text-muted-foreground">
                        {tpl.id}
                      </code>
                    </div>
                  ))}
                  {diff.modified.map((entry) => (
                    <div
                      className="flex flex-col gap-0.5 rounded bg-background/80 px-2 py-1"
                      key={`mod:${entry.id}`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                          {`~ ${entry.name}`}
                        </span>
                        <code className="shrink-0 font-mono text-[10px] text-muted-foreground">
                          {entry.id}
                        </code>
                      </div>
                      <span className="truncate text-[10.5px] text-muted-foreground">
                        {t("clipper.templateDiffFieldsLabel", {
                          fields: entry.changedFields.join(", "),
                        })}
                      </span>
                    </div>
                  ))}
                  {diff.removed.map((tpl) => (
                    <div
                      className="flex items-center justify-between gap-2 rounded bg-background/80 px-2 py-1"
                      key={`rm:${tpl.id}`}
                    >
                      <span className="min-w-0 flex-1 truncate font-medium text-[var(--destructive-text)]">
                        {`- ${tpl.name}`}
                      </span>
                      <code className="shrink-0 font-mono text-[10px] text-muted-foreground">
                        {tpl.id}
                      </code>
                    </div>
                  ))}
                </ScrollArea>
              ) : (
                <p className="m-0 rounded-md border border-border/80 bg-muted/25 px-3 py-2 text-muted-foreground">
                  {t("clipper.templateDiffNoChanges")}
                </p>
              )}
            </>
          ) : null}
        </DialogPanel>

        <DialogFooter className="flex items-center justify-end gap-2">
          <Button disabled={busy} onClick={onCancel} size="sm" type="button" variant="ghost">
            {t("common.cancel")}
          </Button>
          <Button
            data-testid="template-diff-confirm-btn"
            disabled={busy}
            onClick={onConfirm}
            size="sm"
            type="button"
            variant={destructive ? "destructive" : "default"}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
