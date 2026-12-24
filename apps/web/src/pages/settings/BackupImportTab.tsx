import {
  isInkadeError,
  type ImportCommitResult,
  type ImportConflictPolicy,
  type ImportFormat,
  type ImportManifestDiagnostic,
  type ImportPreviewResult,
  type Space,
  type SpaceId,
  IMPORT_CONFLICT_POLICIES,
  IMPORT_FORMATS,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations, isInkadeApiError, type InvalidationSink } from "@inkade/sdk";
import { useInkadeMutation } from "@inkade/client-runtime";
import { Badge, ConfirmActionDialog, InlineCallout } from "@inkade/ui";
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
  readonly importTags: readonly string[];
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
    defaultTags: [...fields.importTags],
  };
  return fields.selectedImportFile
    ? { ...base, file: fields.selectedImportFile, filename: fields.selectedImportFile.name }
    : { ...base, payloadText: fields.textPayload };
}

class EmptyImportPayloadError extends Error {}

function extractManifestDiagnostics(err: unknown): readonly ImportManifestDiagnostic[] {
  let details: Record<string, unknown> | undefined;
  if (isInkadeApiError(err)) {
    details = err.details;
  } else if (isInkadeError(err)) {
    details = err.details;
  }
  if (!details) return [];
  const raw = details["manifestDiagnostics"];
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (entry): entry is ImportManifestDiagnostic =>
      typeof entry === "object" &&
      entry !== null &&
      typeof (entry as { message?: unknown }).message === "string" &&
      typeof (entry as { manifestPath?: unknown }).manifestPath === "string",
  );
}

function ImportDiagnosticsCallout({
  diagnostics,
  title,
  tone,
}: {
  readonly diagnostics: readonly ImportManifestDiagnostic[];
  readonly title: string;
  readonly tone: "warning" | "danger";
}): React.ReactElement | null {
  if (diagnostics.length === 0) return null;
  return (
    <InlineCallout role="alert" title={title} tone={tone}>
      <ul className="list-disc space-y-0.5 pl-4 text-xs">
        {diagnostics.slice(0, 8).map((diag, idx) => (
          <li key={`${diag.manifestPath}-${diag.code}-${diag.itemId ?? idx}`}>
            <span className="font-mono text-[11px]">{diag.manifestPath}</span>
            {` [${diag.code}]: ${diag.message}`}
          </li>
        ))}
      </ul>
    </InlineCallout>
  );
}

interface ForceRollbackTarget {
  readonly batchId: ImportCommitResult["batchId"];
  readonly conflictCount: number;
}

function useBackupImportMutations(
  fields: ImportFormFieldsState,
  setWorkflow: React.Dispatch<React.SetStateAction<ImportWorkflowState>>,
  setRejectedDiagnostics: React.Dispatch<React.SetStateAction<readonly ImportManifestDiagnostic[]>>,
  setForceRollbackTarget: React.Dispatch<React.SetStateAction<ForceRollbackTarget | null>>,
) {
  const { t } = useInkadeTranslation();

  const previewMutation = useInkadeMutation(
    {
      mutationFn: (client) => {
        if (!fields.selectedImportFile && !fields.textPayload.trim()) {
          return Promise.reject(new EmptyImportPayloadError());
        }
        return client.importHub.preview(buildImportPayload(fields));
      },
    },
    {
      onSuccess: (preview) => {
        setRejectedDiagnostics([]);
        setWorkflow({ step: "preview", preview });
      },
      onError: (err) => {
        if (err instanceof EmptyImportPayloadError) {
          inkadeNotifier.error(t("importHub.fileReadErrorToast"));
          return;
        }
        setRejectedDiagnostics(extractManifestDiagnostics(err));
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
      onSuccess: (commit) => {
        setRejectedDiagnostics([]);
        setWorkflow({ step: "result", commit, rolledBack: false });
      },
      onError: (err) => {
        setRejectedDiagnostics(extractManifestDiagnostics(err));
        inkadeNotifier.error(t("importHub.commitFailedToast"), err);
      },
    },
  );

  const rollbackMutation = useInkadeMutation(
    {
      mutationFn: (
        client,
        vars: {
          readonly batchId: ImportCommitResult["batchId"];
          readonly force: boolean;
          readonly purgeCreated: boolean;
        },
      ) =>
        client.auditLogs.rollbackBatch(
          vars.batchId,
          vars.purgeCreated ? { force: vars.force, purgeCreated: true } : { force: vars.force },
        ),
      onSuccessInvalidate: ({ queryClient }) => invalidateAfterImport(queryClient),
    },
    {
      onSuccess: (rolled, vars) => {
        if (rolled.conflicts.length > 0 && !vars.force) {
          setForceRollbackTarget({
            batchId: vars.batchId,
            conflictCount: rolled.conflicts.length,
          });
          notifyBatchRollbackOutcome(rolled, t, "importHub.rollbackSuccessToast");
          return;
        }
        setForceRollbackTarget(null);
        if (rolled.rolledBackCount > 0 || rolled.conflicts.length === 0) {
          setWorkflow((prev) =>
            prev.step === "result" && prev.commit.batchId === vars.batchId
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
  const [rejectedDiagnostics, setRejectedDiagnostics] = useState<readonly ImportManifestDiagnostic[]>([]);
  const [forceRollbackTarget, setForceRollbackTarget] = useState<ForceRollbackTarget | null>(null);
  const [fields, setFields] = useState<ImportFormFieldsState>({
    importFormat: IMPORT_FORMATS.byKey.Obsidian,
    importSpaceId: null,
    conflictPolicy: IMPORT_CONFLICT_POLICIES.byKey.Rename,
    importTags: [],
    selectedImportFile: null,
    textPayload: "",
  });

  const { previewMutation, commitMutation, rollbackMutation } = useBackupImportMutations(
    fields,
    setWorkflow,
    setRejectedDiagnostics,
    setForceRollbackTarget,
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

      <ImportDiagnosticsCallout
        diagnostics={rejectedDiagnostics}
        title={t("settings.importManifestRejectedTitle")}
        tone="danger"
      />

      {workflow.step === "select" ? (
        <ImportSourceForm
          activeSpaces={activeSpaces}
          conflictPolicy={fields.conflictPolicy}
          importFormat={fields.importFormat}
          importSpaceId={fields.importSpaceId}
          importTags={fields.importTags}
          onConflictPolicyChange={(conflictPolicy) => patchFields({ conflictPolicy })}
          onFileChange={(selectedImportFile) => patchFields({ selectedImportFile })}
          onFormatChange={(importFormat) => patchFields({ importFormat })}
          onPreview={() => previewMutation.mutate(undefined)}
          onSpaceChange={(importSpaceId) => patchFields({ importSpaceId })}
          onTagsChange={(importTags) => patchFields({ importTags })}
          onTextPayloadChange={(textPayload) => patchFields({ textPayload })}
          previewLoading={previewMutation.isPending}
          selectedImportFile={fields.selectedImportFile}
          textPayload={fields.textPayload}
        />
      ) : null}

      {workflow.step === "preview" ? (
        <>
          {workflow.preview.completeness === "partial" ? (
            <ImportDiagnosticsCallout
              diagnostics={workflow.preview.manifestDiagnostics ?? []}
              title={t("settings.importPartialResultHint")}
              tone="warning"
            />
          ) : null}
          <BackupImportPreviewPanel
            commitLoading={commitMutation.isPending}
            onBack={() => {
              setRejectedDiagnostics([]);
              setWorkflow({ step: "select" });
            }}
            onCommit={() => commitMutation.mutate(undefined)}
            previewResult={workflow.preview}
          />
        </>
      ) : null}

      {workflow.step === "result" ? (
        <>
          {workflow.commit.completeness === "partial" ? (
            <ImportDiagnosticsCallout
              diagnostics={workflow.commit.manifestDiagnostics ?? []}
              title={t("settings.importPartialResultHint")}
              tone="warning"
            />
          ) : null}
          <BackupImportResultPanel
            commitResult={workflow.commit}
            onReset={() => {
              setRejectedDiagnostics([]);
              setForceRollbackTarget(null);
              setWorkflow({ step: "select" });
              patchFields({ selectedImportFile: null, textPayload: "" });
            }}
            onRollback={() =>
              rollbackMutation.mutateAsync({
                batchId: workflow.commit.batchId,
                force: false,
                purgeCreated: workflow.commit.createdSpaceIds.length > 0,
              })
            }
            rollbackLoading={rollbackMutation.isPending}
            rolledBack={workflow.rolledBack}
          />
          <ConfirmActionDialog
            confirmLabel={t("settings.importForceRollbackConfirmAction")}
            description={t("settings.importForceRollbackConfirmDescription", {
              count: forceRollbackTarget?.conflictCount ?? 0,
            })}
            destructive
            onConfirm={() => {
              if (!forceRollbackTarget) return;
              rollbackMutation.mutate({
                batchId: forceRollbackTarget.batchId,
                force: true,
                purgeCreated: workflow.commit.createdSpaceIds.length > 0,
              });
            }}
            onOpenChange={(open) => {
              if (!open && !rollbackMutation.isPending) setForceRollbackTarget(null);
            }}
            open={forceRollbackTarget !== null}
            pending={rollbackMutation.isPending}
            testId="import-force-rollback-confirm-dialog"
            title={t("settings.importForceRollbackConfirmTitle")}
          />
        </>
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
