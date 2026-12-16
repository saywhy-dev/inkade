import type { DocumentKind, DocumentSummary, Space } from "@inkade/core";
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
  InlineCallout,
} from "@inkade/ui";
import { AlertTriangleIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo } from "react";
import { getDocumentKindLabel } from "../shell/document-kind-ui-registry.ts";

export type InboxBatchPreviewMode = "archive_filtered" | "clear_read";

export interface InboxBatchPreviewDialogProps {
  readonly open: boolean;
  readonly mode: InboxBatchPreviewMode;
  readonly docs: readonly DocumentSummary[];
  readonly spaces: readonly Space[];
  readonly hasMoreFeed: boolean;
  readonly pending: boolean;
  readonly onClose: () => void;
  readonly onConfirm: (docs: readonly DocumentSummary[]) => void;
}

export function InboxBatchPreviewDialog({
  open,
  mode,
  docs,
  spaces,
  hasMoreFeed,
  pending,
  onClose,
  onConfirm,
}: InboxBatchPreviewDialogProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  const kindBreakdown = useMemo(() => {
    const counts = new Map<DocumentKind, number>();
    for (const doc of docs) {
      counts.set(doc.kind, (counts.get(doc.kind) ?? 0) + 1);
    }
    return [...counts.entries()].map(([kind, count]) => ({
      kind,
      label: getDocumentKindLabel(kind, t),
      count,
    }));
  }, [docs, t]);

  const spaceBreakdown = useMemo(() => {
    const spaceNameById = new Map(spaces.map((space) => [space.id, space.name]));
    const counts = new Map<string, { readonly label: string; readonly count: number }>();
    for (const doc of docs) {
      const prev = counts.get(doc.spaceId);
      counts.set(doc.spaceId, {
        label: prev?.label ?? spaceNameById.get(doc.spaceId) ?? doc.spaceId,
        count: (prev?.count ?? 0) + 1,
      });
    }
    return [...counts.entries()].map(([spaceId, info]) => ({
      spaceId,
      label: info.label,
      count: info.count,
    }));
  }, [docs, spaces]);

  const title =
    mode === "clear_read"
      ? t("inbox.batchPreviewClearReadTitle")
      : t("inbox.batchPreviewTitle");

  return (
    <Dialog onOpenChange={(nextOpen) => { if (!nextOpen) onClose(); }} open={open}>
      <DialogPopup className="max-w-md" data-testid="inbox-batch-preview-dialog">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2">
            <span>{title}</span>
            <Badge size="sm" variant="outline" data-testid="inbox-batch-preview-scope-badge">
              {t("inbox.batchPreviewScopeBadge")}
            </Badge>
          </DialogTitle>
          <DialogDescription>
            {docs.length > 0
              ? t("inbox.batchPreviewScopeDesc", { count: docs.length })
              : t("inbox.batchPreviewEmpty")}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="space-y-3 text-xs">
          {hasMoreFeed ? (
            <InlineCallout
              className="items-start p-2.5"
              icon={<AlertTriangleIcon className="mt-0.5" />}
              role="status"
              testId="inbox-batch-preview-pagination-warning"
              tone="warning"
            >
              {t("inbox.batchPreviewHasMoreWarning")}
            </InlineCallout>
          ) : null}
          {docs.length > 0 ? (
            <>
              <div className="space-y-1.5" data-testid="inbox-batch-preview-kinds">
                <p className="text-[11px] font-medium text-muted-foreground">
                  {t("inbox.batchPreviewByKind")}
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {kindBreakdown.map((item) => (
                    <Badge
                      className="gap-1 bg-muted/40 px-2 font-medium text-foreground"
                      key={item.kind}
                      size="sm"
                      variant="outline"
                    >
                      <span>{item.label}</span>
                      <span className="font-mono tabular-nums text-muted-foreground">
                        {item.count}
                      </span>
                    </Badge>
                  ))}
                </div>
              </div>
              <div className="space-y-1.5" data-testid="inbox-batch-preview-spaces">
                <p className="text-[11px] font-medium text-muted-foreground">
                  {t("inbox.batchPreviewBySpace")}
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {spaceBreakdown.map((item) => (
                    <Badge
                      className="gap-1 bg-muted/40 px-2 font-medium text-foreground"
                      key={item.spaceId}
                      size="sm"
                      variant="outline"
                    >
                      <span>{item.label}</span>
                      <span className="font-mono tabular-nums text-muted-foreground">
                        {item.count}
                      </span>
                    </Badge>
                  ))}
                </div>
              </div>
            </>
          ) : null}
        </DialogPanel>
        <DialogFooter>
          <Button
            disabled={pending}
            onClick={onClose}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("common.cancel")}
          </Button>
          <Button
            data-testid="inbox-batch-preview-confirm"
            disabled={pending || docs.length === 0}
            loading={pending}
            onClick={() => onConfirm(docs)}
            size="sm"
          >
            {t("inbox.batchPreviewConfirm", { count: docs.length })}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
