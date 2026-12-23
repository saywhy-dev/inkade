import type { ImportCommitResult, ImportPreviewResult } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  ConfirmActionDialog,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@inkade/ui";
import { AlertTriangleIcon, CheckCircleIcon, RotateCcwIcon } from "@inkade/ui/icons";
import type React from "react";
import { useRef, useState } from "react";
import { getDocumentKindLabel } from "../../features/shell/document-kind-ui-registry.ts";

const PREVIEW_VISIBLE_LIMIT = 80;

export interface BackupImportPreviewPanelProps {
  readonly previewResult: ImportPreviewResult;
  readonly commitLoading: boolean;
  readonly onBack: () => void;
  readonly onCommit: () => void;
}

function PreviewStatsBadges({ previewResult }: { readonly previewResult: ImportPreviewResult }): React.ReactElement {
  const { t } = useInkadeTranslation();
  const stats = [
    [t("importHub.statDocs"), previewResult.items.length],
    [t("importHub.statNewSpaces"), previewResult.spacesToCreate],
    [t("importHub.statAttachments"), previewResult.attachmentsToImport],
    [t("importHub.statWikilinks"), previewResult.wikilinksToRebind],
    [t("importHub.statSchemaFields"), previewResult.schemaFieldsToAdd],
    [t("importHub.statDuplicates"), previewResult.documentsSkipped],
  ] as const;
  return (
    <div className="flex flex-wrap gap-2">
      {stats.map(([label, value]) => (
        <Badge key={label} variant="outline">{label}: {value}</Badge>
      ))}
    </div>
  );
}

function PreviewWarnings({ count, warnings }: { readonly count: number; readonly warnings: readonly string[] }): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (count === 0) return null;
  const seen = new Map<string, number>();
  const keyedWarnings = warnings.slice(0, 6).map((warning) => {
    const occurrence = (seen.get(warning) ?? 0) + 1;
    seen.set(warning, occurrence);
    return {
      key: occurrence === 1 ? warning : `${warning}#${occurrence}`,
      warning,
    };
  });
  return (
    <div className="rounded-lg border border-warning-border bg-warning-subtle p-3 text-xs text-warning-text">
      <div className="mb-1 flex items-center gap-1.5 font-semibold">
        <AlertTriangleIcon className="size-3.5" />
        <span>{t("importHub.warningsHeading", { count })}</span>
      </div>
      <ul className="list-disc space-y-0.5 pl-4">
        {keyedWarnings.map(({ key, warning }) => <li key={key}>{warning}</li>)}
      </ul>
    </div>
  );
}

function PreviewTable({ items }: { readonly items: ImportPreviewResult["items"] }): React.ReactElement {
  const { t } = useInkadeTranslation();
  const actionLabels: Readonly<Record<string, string>> = {
    create: t("importHub.actionCreate"),
    overwrite: t("importHub.actionOverwrite"),
    skip: t("importHub.actionSkip"),
    rename: t("importHub.actionRename"),
  };
  const seen = new Map<string, number>();
  const keyedItems = items.map((item) => {
    const base = `${item.sourcePath}|${item.title}|${item.action}|${item.targetSpaceName}`;
    const occurrence = (seen.get(base) ?? 0) + 1;
    seen.set(base, occurrence);
    return {
      key: occurrence === 1 ? base : `${base}#${occurrence}`,
      item,
    };
  });
  return (
    <Table
      className="table-fixed text-left text-xs"
      containerClassName="relative w-full overflow-x-auto rounded-lg border border-border"
      maxHeight="14rem"
    >
      <TableHeader className="border-b bg-muted/50 text-muted-foreground">
        <TableRow>
          <TableHead className="w-[38%] px-3 py-1.5 font-medium">{t("importHub.colTitle")}</TableHead>
          <TableHead className="w-[14%] px-3 py-1.5 font-medium">{t("importHub.colAction")}</TableHead>
          <TableHead className="w-[24%] px-3 py-1.5 font-medium">{t("importHub.colTargetSpace")}</TableHead>
          <TableHead className="w-[14%] px-3 py-1.5 font-medium">{t("importHub.colKind")}</TableHead>
          <TableHead className="w-[10%] px-3 py-1.5 text-right font-medium">{t("importHub.colLinks")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody className="divide-y divide-border/60">
        {keyedItems.map(({ key, item }) => (
          <TableRow key={key}>
            <TableCell className="truncate px-3 py-1.5 font-medium text-foreground">{item.title}</TableCell>
            <TableCell className="px-3 py-1.5">
              <Badge size="sm" variant="outline">{actionLabels[item.action] ?? item.action}</Badge>
            </TableCell>
            <TableCell className="truncate px-3 py-1.5 font-mono text-[11px] text-muted-foreground">
              {item.targetSpaceName || "/"}
            </TableCell>
            <TableCell className="px-3 py-1.5 text-muted-foreground">{getDocumentKindLabel(item.kind, t)}</TableCell>
            <TableCell className="px-3 py-1.5 text-right font-mono text-muted-foreground tabular-nums">{item.wikilinksCount}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function PreviewTruncationFooter({
  expanded,
  total,
  onToggle,
}: {
  readonly expanded: boolean;
  readonly total: number;
  readonly onToggle: () => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (total <= PREVIEW_VISIBLE_LIMIT) return null;
  return (
    <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-muted/30 px-2.5 py-1.5 text-[11px] text-muted-foreground">
      <span>{t("wave1Ui.importPreviewTruncated", { visible: PREVIEW_VISIBLE_LIMIT, total })}</span>
      <Button onClick={onToggle} size="xs" type="button" variant="ghost">
        {expanded ? t("wave1Ui.importPreviewCollapse") : t("wave1Ui.importPreviewExpand")}
      </Button>
    </div>
  );
}

export function BackupImportPreviewPanel({
  previewResult,
  commitLoading,
  onBack,
  onCommit,
}: BackupImportPreviewPanelProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [expanded, setExpanded] = useState(false);
  const commitGuardRef = useRef(false);
  const visibleItems = expanded
    ? previewResult.items
    : previewResult.items.slice(0, PREVIEW_VISIBLE_LIMIT);

  return (
    <div className="flex flex-col gap-4">
      <p className="text-xs font-medium text-foreground">
        {t("importHub.previewSummary", {
          docs: previewResult.items.length,
          spaces: previewResult.spacesToCreate,
        })}
      </p>
      <PreviewStatsBadges previewResult={previewResult} />
      <PreviewWarnings count={previewResult.warnings.length} warnings={previewResult.warnings} />
      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-foreground">{t("importHub.previewTableTitle")}</span>
        <PreviewTable items={visibleItems} />
        <PreviewTruncationFooter
          expanded={expanded}
          onToggle={() => setExpanded((prev) => !prev)}
          total={previewResult.items.length}
        />
      </div>
      <div className="flex items-center justify-between gap-2">
        <Button disabled={commitLoading} onClick={onBack} size="sm" type="button" variant="outline">{t("importHub.backBtn")}</Button>
        <Button
          disabled={commitLoading}
          loading={commitLoading}
          onClick={() => {
            if (commitLoading || commitGuardRef.current) return;
            commitGuardRef.current = true;
            try {
              onCommit();
            } finally {
              commitGuardRef.current = false;
            }
          }}
          size="sm"
          type="button"
        >
          {commitLoading ? t("importHub.committingBtn") : t("importHub.commitBtn")}
        </Button>
      </div>
    </div>
  );
}

export interface BackupImportResultPanelProps {
  readonly commitResult: ImportCommitResult;
  readonly rollbackLoading: boolean;
  readonly rolledBack: boolean;
  readonly onRollback: () => Promise<unknown> | void;
  readonly onReset: () => void;
}

export function BackupImportResultPanel({
  commitResult,
  rollbackLoading,
  rolledBack,
  onRollback,
  onReset,
}: BackupImportResultPanelProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [rollbackPendingLocal, setRollbackPendingLocal] = useState(false);
  const rollbackGuardRef = useRef(false);
  const effectiveRollbackPending = rollbackLoading || rollbackPendingLocal;

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-success-border bg-success-subtle p-4">
      <div className="flex items-center gap-2 text-sm font-semibold text-success-text">
        <CheckCircleIcon className="size-4" />
        <span>{t("importHub.commitSuccessTitle")}</span>
      </div>
      <p className="text-xs text-foreground">
        {t("importHub.commitResultSummary", {
          created: commitResult.createdDocumentIds.length,
          updated: commitResult.updatedDocumentIds.length,
          skipped: commitResult.skippedCount,
          attachments: commitResult.attachmentIds.length,
          wikilinks: commitResult.wikilinksReboundCount,
        })}
      </p>
      <p className="font-mono text-[11px] text-muted-foreground">
        {t("importHub.batchIdLabel", { batchId: commitResult.batchId })}
      </p>
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <Button
          disabled={rollbackLoading || rolledBack}
          loading={rollbackLoading}
          onClick={() => setConfirmOpen(true)}
          size="sm"
          type="button"
          variant="outline"
        >
          <RotateCcwIcon />
          <span>
            {rollbackLoading ? t("importHub.rollingBackBtn") : t("importHub.rollbackBatchBtn")}
          </span>
        </Button>

        <Button onClick={onReset} size="sm" type="button" variant="ghost">
          {t("importHub.resetBtn")}
        </Button>
      </div>
      <ConfirmActionDialog
        confirmLabel={t("wave1Ui.importRollbackConfirmAction")}
        description={t("wave1Ui.importRollbackConfirmDescription", {
          count: commitResult.createdDocumentIds.length,
        })}
        destructive
        onConfirm={() => {
          if (effectiveRollbackPending || rollbackGuardRef.current) return;
          const result = onRollback();
          if (result && typeof result.then === "function") {
            rollbackGuardRef.current = true;
            setRollbackPendingLocal(true);
            void result
              .then(
                () => {
                  setConfirmOpen(false);
                },
                () => {
                  // Error toast is handled by the caller mutation.
                },
              )
              .finally(() => {
                rollbackGuardRef.current = false;
                setRollbackPendingLocal(false);
              });
            return;
          }
          setConfirmOpen(false);
        }}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && effectiveRollbackPending) return;
          setConfirmOpen(nextOpen);
        }}
        open={confirmOpen}
        pending={effectiveRollbackPending}
        testId="import-rollback-confirm-dialog"
        title={t("wave1Ui.importRollbackConfirmTitle")}
      />
    </div>
  );
}
