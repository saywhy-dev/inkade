import type { ImportCommitResult, ImportPreviewResult } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@inkade/ui";
import { CheckCircleIcon } from "@solar-icons/react/linear/check-circle";
import { DangerTriangleIcon } from "@solar-icons/react/linear/danger-triangle";
import { RotateAnticlockwiseIcon } from "@solar-icons/react/linear/rotate-anticlockwise";
import type React from "react";

export interface BackupImportPreviewPanelProps {
  readonly previewResult: ImportPreviewResult;
  readonly commitLoading: boolean;
  readonly onBack: () => void;
  readonly onCommit: () => void;
}

export function BackupImportPreviewPanel({
  previewResult,
  commitLoading,
  onBack,
  onCommit,
}: BackupImportPreviewPanelProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  const actionLabels: Readonly<Record<string, string>> = {
    create: t("importHub.actionCreate"),
    overwrite: t("importHub.actionOverwrite"),
    skip: t("importHub.actionSkip"),
    rename: t("importHub.actionRename"),
  };

  const kindLabels: Readonly<Record<string, string>> = {
    article: t("common.kindArticle"),
    outline: t("common.kindOutline"),
    clip: t("common.kindClip"),
  };

  return (
    <div className="flex flex-col gap-4">
      <p className="text-xs font-medium text-foreground">
        {t("importHub.previewSummary", {
          docs: previewResult.items.length,
          spaces: previewResult.spacesToCreate,
        })}
      </p>

      <div className="flex flex-wrap gap-2">
        <Badge variant="outline">
          {t("importHub.statDocs")}: {previewResult.items.length}
        </Badge>
        <Badge variant="outline">
          {t("importHub.statNewSpaces")}: {previewResult.spacesToCreate}
        </Badge>
        <Badge variant="outline">
          {t("importHub.statAttachments")}: {previewResult.attachmentsToImport}
        </Badge>
        <Badge variant="outline">
          {t("importHub.statWikilinks")}: {previewResult.wikilinksToRebind}
        </Badge>
        <Badge variant="outline">
          {t("importHub.statSchemaFields")}: {previewResult.schemaFieldsToAdd}
        </Badge>
        <Badge variant="outline">
          {t("importHub.statDuplicates")}: {previewResult.documentsSkipped}
        </Badge>
      </div>

      {previewResult.warnings.length > 0 && (
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-300">
          <div className="mb-1 flex items-center gap-1.5 font-semibold">
            <DangerTriangleIcon className="size-3.5" />
            <span>
              {t("importHub.warningsHeading", { count: previewResult.warnings.length })}
            </span>
          </div>
          <ul className="list-disc space-y-0.5 pl-4">
            {previewResult.warnings.slice(0, 6).map((w, idx) => (
              <li key={idx}>{w}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-foreground">
          {t("importHub.previewTableTitle")}
        </span>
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
            {previewResult.items.slice(0, 80).map((item, idx) => (
              <TableRow key={idx}>
                <TableCell className="truncate px-3 py-1.5 font-medium text-foreground">{item.title}</TableCell>
                <TableCell className="px-3 py-1.5">
                  <Badge size="sm" variant="outline">
                    {actionLabels[item.action] ?? item.action}
                  </Badge>
                </TableCell>
                <TableCell className="truncate px-3 py-1.5 font-mono text-[11px] text-muted-foreground">
                  {item.targetSpaceName || "/"}
                </TableCell>
                <TableCell className="px-3 py-1.5 text-muted-foreground">
                  {kindLabels[item.kind] ?? item.kind}
                </TableCell>
                <TableCell className="px-3 py-1.5 text-right font-mono tabular-nums text-muted-foreground">
                  {item.wikilinksCount}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      <div className="flex items-center justify-between gap-2">
        <Button onClick={onBack} size="sm" type="button" variant="outline">
          {t("importHub.backBtn")}
        </Button>
        <Button
          disabled={commitLoading}
          loading={commitLoading}
          onClick={onCommit}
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
  readonly onRollback: () => void;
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

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-emerald-500/30 bg-emerald-500/8 p-4">
      <div className="flex items-center gap-2 text-sm font-semibold text-emerald-700 dark:text-emerald-300">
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
          onClick={onRollback}
          size="sm"
          type="button"
          variant="outline"
        >
          <RotateAnticlockwiseIcon />
          <span>
            {rollbackLoading ? t("importHub.rollingBackBtn") : t("importHub.rollbackBatchBtn")}
          </span>
        </Button>

        <Button onClick={onReset} size="sm" type="button" variant="ghost">
          {t("importHub.resetBtn")}
        </Button>
      </div>
    </div>
  );
}
