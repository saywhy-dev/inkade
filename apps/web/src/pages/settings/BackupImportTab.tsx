import {
  type ImportCommitResult,
  type ImportConflictPolicy,
  type ImportFormat,
  type ImportPreviewResult,
  parseTagListInput,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import { Badge } from "@inkade/ui";
import { MoveToFolderIcon } from "@solar-icons/react/linear/move-to-folder";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useState } from "react";
import {
  inkadeNotifier,
  notifyBatchRollbackOutcome,
} from "../../features/shell/notifier.ts";
import { ImportSourceForm } from "./backup/ImportSourceForm.tsx";
import {
  BackupImportPreviewPanel,
  BackupImportResultPanel,
} from "./BackupImportPreviewPanel.tsx";

export type ImportWorkflowState =
  | { readonly step: "select" }
  | { readonly step: "preview"; readonly preview: ImportPreviewResult }
  | {
      readonly step: "result";
      readonly commit: ImportCommitResult;
      readonly rolledBack: boolean;
    };

export interface BackupImportTabProps {
  readonly activeSpaces: readonly Space[];
}

export function BackupImportTab({ activeSpaces }: BackupImportTabProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const queryClient = useQueryClient();

  const [workflow, setWorkflow] = useState<ImportWorkflowState>({ step: "select" });
  const [importFormat, setImportFormat] = useState<ImportFormat>("obsidian");
  const [importSpaceId, setImportSpaceId] = useState<SpaceId | null>(null);
  const [conflictPolicy, setConflictPolicy] = useState<ImportConflictPolicy>("rename");
  const [importTagsRaw, setImportTagsRaw] = useState("");
  const [selectedImportFile, setSelectedImportFile] = useState<File | null>(null);
  const [textPayload, setTextPayload] = useState("");

  const buildImportPayload = () => {
    const tags = parseTagListInput(importTagsRaw);
    const base = {
      format: importFormat,
      targetSpaceId: importSpaceId ?? undefined,
      conflictPolicy,
      defaultTags: tags,
    };
    return selectedImportFile
      ? { ...base, file: selectedImportFile, filename: selectedImportFile.name }
      : { ...base, payloadText: textPayload };
  };

  const invalidateAfterImport = async (): Promise<void> => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "documents"] }),
      queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "spaces"] }),
      queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "audit-batches"] }),
      queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() }),
    ]);
  };

  const previewMutation = useMutation({
    mutationFn: () => {
      if (!selectedImportFile && !textPayload.trim()) {
        return Promise.reject(new Error(t("importHub.fileReadErrorToast")));
      }
      return client.importHub.preview(buildImportPayload());
    },
    onSuccess: (preview) => setWorkflow({ step: "preview", preview }),
    onError: (err) => {
      if (err instanceof Error && err.message === t("importHub.fileReadErrorToast")) {
        inkadeNotifier.error(err.message);
        return;
      }
      inkadeNotifier.error(t("importHub.previewFailedToast"), err);
    },
  });

  const commitMutation = useMutation({
    mutationFn: () => client.importHub.commit(buildImportPayload()),
    onSuccess: async (commit) => {
      setWorkflow({ step: "result", commit, rolledBack: false });
      await invalidateAfterImport();
    },
    onError: (err) => inkadeNotifier.error(t("importHub.commitFailedToast"), err),
  });

  const rollbackMutation = useMutation({
    mutationFn: (batchId: ImportCommitResult["batchId"]) =>
      client.auditLogs.rollbackBatch(batchId, { force: true }),
    onSuccess: async (rolled, batchId) => {
      if (rolled.rolledBackCount > 0 || rolled.conflicts.length === 0) {
        setWorkflow((prev) =>
          prev.step === "result" && prev.commit.batchId === batchId
            ? { ...prev, rolledBack: true }
            : prev,
        );
      }
      await invalidateAfterImport();
      notifyBatchRollbackOutcome(rolled, t, "importHub.rollbackSuccessToast");
    },
    onError: (err) => inkadeNotifier.error(t("importHub.rollbackFailedToast"), err),
  });

  return (
    <section className="flex flex-col gap-4 rounded-xl border border-border bg-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <MoveToFolderIcon className="size-4 text-primary" />
            <span>{t("importHub.sectionTitle")}</span>
          </h3>
          <p className="text-xs text-muted-foreground">{t("importHub.sectionDesc")}</p>
        </div>
        <div className="flex items-center gap-1.5 text-[11px]">
          {(
            [
              ["select", t("importHub.stepSelect")],
              ["preview", t("importHub.stepPreview")],
              ["result", t("importHub.stepResult")],
            ] as const
          ).map(([stepId, label]) => (
            <Badge
              className={
                workflow.step === stepId
                  ? "border-primary/40 bg-primary/10 font-semibold text-foreground"
                  : "text-muted-foreground"
              }
              key={stepId}
              variant="outline"
            >
              {label}
            </Badge>
          ))}
        </div>
      </div>

      {workflow.step === "select" && (
        <ImportSourceForm
          activeSpaces={activeSpaces}
          conflictPolicy={conflictPolicy}
          importFormat={importFormat}
          importSpaceId={importSpaceId}
          importTagsRaw={importTagsRaw}
          onConflictPolicyChange={setConflictPolicy}
          onFileChange={setSelectedImportFile}
          onFormatChange={setImportFormat}
          onPreview={() => previewMutation.mutate()}
          onSpaceChange={setImportSpaceId}
          onTagsChange={setImportTagsRaw}
          onTextPayloadChange={setTextPayload}
          previewLoading={previewMutation.isPending}
          selectedImportFile={selectedImportFile}
          textPayload={textPayload}
        />
      )}

      {workflow.step === "preview" && (
        <BackupImportPreviewPanel
          commitLoading={commitMutation.isPending}
          onBack={() => setWorkflow({ step: "select" })}
          onCommit={() => commitMutation.mutate()}
          previewResult={workflow.preview}
        />
      )}

      {workflow.step === "result" && (
        <BackupImportResultPanel
          commitResult={workflow.commit}
          onReset={() => {
            setWorkflow({ step: "select" });
            setSelectedImportFile(null);
            setTextPayload("");
          }}
          onRollback={() => rollbackMutation.mutate(workflow.commit.batchId)}
          rollbackLoading={rollbackMutation.isPending}
          rolledBack={workflow.rolledBack}
        />
      )}
    </section>
  );
}
