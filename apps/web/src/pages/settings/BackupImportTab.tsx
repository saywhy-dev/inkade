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
import { inkadeInvalidations, type InvalidationSink } from "@inkade/sdk";
import { useInkadeMutation } from "@inkade/sdk/react";
import { Badge } from "@inkade/ui";
import { FolderMoveIcon } from "@inkade/ui/icons";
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

type ImportWorkflowState =
  | { readonly step: "select" }
  | { readonly step: "preview"; readonly preview: ImportPreviewResult }
  | {
      readonly step: "result";
      readonly commit: ImportCommitResult;
      readonly rolledBack: boolean;
    };

export interface BackupImportContentProps {
  readonly activeSpaces: readonly Space[];
}

export type BackupImportTabProps = BackupImportContentProps;

interface ImportFormFieldsState {
  readonly importFormat: ImportFormat;
  readonly importSpaceId: SpaceId | null;
  readonly conflictPolicy: ImportConflictPolicy;
  readonly importTagsRaw: string;
  readonly selectedImportFile: File | null;
  readonly textPayload: string;
}

function invalidateAfterImport(sink: InvalidationSink): readonly unknown[] {
  return [
    ...inkadeInvalidations.documentChanged(sink),
    ...inkadeInvalidations.spaceChanged(sink),
    ...inkadeInvalidations.auditChanged(sink),
  ];
}

function buildImportPayload(fields: ImportFormFieldsState) {
  const base = {
    format: fields.importFormat,
    targetSpaceId: fields.importSpaceId ?? undefined,
    conflictPolicy: fields.conflictPolicy,
    defaultTags: parseTagListInput(fields.importTagsRaw),
  };
  return fields.selectedImportFile
    ? { ...base, file: fields.selectedImportFile, filename: fields.selectedImportFile.name }
    : { ...base, payloadText: fields.textPayload };
}

function useBackupImportMutations(
  fields: ImportFormFieldsState,
  setWorkflow: React.Dispatch<React.SetStateAction<ImportWorkflowState>>,
) {
  const { t } = useInkadeTranslation();

  const previewMutation = useInkadeMutation(
    {
      mutationFn: (client) => {
        if (!fields.selectedImportFile && !fields.textPayload.trim()) {
          return Promise.reject(new Error(t("importHub.fileReadErrorToast")));
        }
        return client.importHub.preview(buildImportPayload(fields));
      },
    },
    {
      onSuccess: (preview) => setWorkflow({ step: "preview", preview }),
      onError: (err) => {
        if (err instanceof Error && err.message === t("importHub.fileReadErrorToast")) {
          inkadeNotifier.error(err.message);
          return;
        }
        inkadeNotifier.error(t("importHub.previewFailedToast"), err);
      },
    },
  );

  const commitMutation = useInkadeMutation(
    {
      mutationFn: (client) => client.importHub.commit(buildImportPayload(fields)),
      onSuccessInvalidate: ({ queryClient }) => invalidateAfterImport(queryClient),
    },
    {
      onSuccess: (commit) => setWorkflow({ step: "result", commit, rolledBack: false }),
      onError: (err) => inkadeNotifier.error(t("importHub.commitFailedToast"), err),
    },
  );

  const rollbackMutation = useInkadeMutation(
    {
      mutationFn: (client, batchId: ImportCommitResult["batchId"]) =>
        client.auditLogs.rollbackBatch(batchId, { force: true }),
      onSuccessInvalidate: ({ queryClient }) => invalidateAfterImport(queryClient),
    },
    {
      onSuccess: (rolled, batchId) => {
        if (rolled.rolledBackCount > 0 || rolled.conflicts.length === 0) {
          setWorkflow((prev) =>
            prev.step === "result" && prev.commit.batchId === batchId
              ? { ...prev, rolledBack: true }
              : prev,
          );
        }
        notifyBatchRollbackOutcome(rolled, t, "importHub.rollbackSuccessToast");
      },
      onError: (err) => inkadeNotifier.error(t("importHub.rollbackFailedToast"), err),
    },
  );

  return { previewMutation, commitMutation, rollbackMutation };
}

function ImportStepBadges({ step }: { readonly step: ImportWorkflowState["step"] }): React.ReactElement {
  const { t } = useInkadeTranslation();
  const stepLabels = [
    ["select", t("importHub.stepSelect")],
    ["preview", t("importHub.stepPreview")],
    ["result", t("importHub.stepResult")],
  ] as const;

  return (
    <div className="flex items-center gap-1.5 text-[11px]">
      {stepLabels.map(([stepId, label]) => (
        <Badge
          className={
            step === stepId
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
  );
}

function BackupImportWorkflow({
  activeSpaces,
  showCardHeader,
}: BackupImportContentProps & { readonly showCardHeader: boolean }): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [workflow, setWorkflow] = useState<ImportWorkflowState>({ step: "select" });
  const [fields, setFields] = useState<ImportFormFieldsState>({
    importFormat: "obsidian",
    importSpaceId: null,
    conflictPolicy: "rename",
    importTagsRaw: "",
    selectedImportFile: null,
    textPayload: "",
  });

  const { previewMutation, commitMutation, rollbackMutation } = useBackupImportMutations(
    fields,
    setWorkflow,
  );
  const patchFields = (patch: Partial<ImportFormFieldsState>): void =>
    setFields((prev) => ({ ...prev, ...patch }));

  const stepBadges = <ImportStepBadges step={workflow.step} />;

  return (
    <section
      className={
        showCardHeader
          ? "flex flex-col gap-4 rounded-xl border border-border bg-card p-4"
          : "flex flex-col gap-4"
      }
    >
      {showCardHeader ? (
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex flex-col gap-0.5">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <FolderMoveIcon className="size-4 text-primary" />
              <span>{t("importHub.sectionTitle")}</span>
            </h3>
            <p className="text-xs text-muted-foreground">{t("importHub.sectionDesc")}</p>
          </div>
          {stepBadges}
        </div>
      ) : (
        stepBadges
      )}

      {workflow.step === "select" ? (
        <ImportSourceForm
          activeSpaces={activeSpaces}
          conflictPolicy={fields.conflictPolicy}
          importFormat={fields.importFormat}
          importSpaceId={fields.importSpaceId}
          importTagsRaw={fields.importTagsRaw}
          onConflictPolicyChange={(conflictPolicy) => patchFields({ conflictPolicy })}
          onFileChange={(selectedImportFile) => patchFields({ selectedImportFile })}
          onFormatChange={(importFormat) => patchFields({ importFormat })}
          onPreview={() => previewMutation.mutate(undefined)}
          onSpaceChange={(importSpaceId) => patchFields({ importSpaceId })}
          onTagsChange={(importTagsRaw) => patchFields({ importTagsRaw })}
          onTextPayloadChange={(textPayload) => patchFields({ textPayload })}
          previewLoading={previewMutation.isPending}
          selectedImportFile={fields.selectedImportFile}
          textPayload={fields.textPayload}
        />
      ) : null}

      {workflow.step === "preview" ? (
        <BackupImportPreviewPanel
          commitLoading={commitMutation.isPending}
          onBack={() => setWorkflow({ step: "select" })}
          onCommit={() => commitMutation.mutate(undefined)}
          previewResult={workflow.preview}
        />
      ) : null}

      {workflow.step === "result" ? (
        <BackupImportResultPanel
          commitResult={workflow.commit}
          onReset={() => {
            setWorkflow({ step: "select" });
            patchFields({ selectedImportFile: null, textPayload: "" });
          }}
          onRollback={() => rollbackMutation.mutate(workflow.commit.batchId)}
          rollbackLoading={rollbackMutation.isPending}
          rolledBack={workflow.rolledBack}
        />
      ) : null}
    </section>
  );
}

/** Frameless import workflow content for dialogs that already own header and padding. */
export function BackupImportContent({ activeSpaces }: BackupImportContentProps): React.ReactElement {
  return <BackupImportWorkflow activeSpaces={activeSpaces} showCardHeader={false} />;
}

export function BackupImportTab({ activeSpaces }: BackupImportTabProps): React.ReactElement {
  return <BackupImportWorkflow activeSpaces={activeSpaces} showCardHeader />;
}
