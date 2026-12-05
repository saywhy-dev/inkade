import {
  asSpaceId,
  IMPORT_CONFLICT_POLICIES,
  IMPORT_FORMATS,
  type ImportCommitResult,
  type ImportConflictPolicy,
  type ImportFormat,
  type ImportPreviewResult,
  type Space,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import {
  Badge,
  Button,
  Input,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  Textarea,
} from "@inkade/ui";
import { useQueryClient } from "@tanstack/react-query";
import { CloseIcon } from "@solar-icons/react/linear/close";
import { CloudUploadIcon } from "@solar-icons/react/linear/cloud-upload";
import { MoveToFolderIcon } from "@solar-icons/react/linear/move-to-folder";
import type React from "react";
import { useRef, useState } from "react";
import { notifyBatchRollbackOutcome } from "../../features/shell/notifier.ts";
import { showErrorToast } from "../../lib/undo.ts";
import {
  BackupImportPreviewPanel,
  BackupImportResultPanel,
} from "./BackupImportPreviewPanel.tsx";

export function parseCommaTags(raw: string): string[] {
  return raw
    .split(/[,\s]+/)
    .map((item) => item.trim().replace(/^#/, ""))
    .filter(Boolean);
}

export interface BackupImportTabProps {
  readonly activeSpaces: readonly Space[];
}

export function BackupImportTab({ activeSpaces }: BackupImportTabProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const queryClient = useQueryClient();

  const importFileRef = useRef<HTMLInputElement>(null);
  const [importStep, setImportStep] = useState<"select" | "preview" | "result">("select");
  const [importFormat, setImportFormat] = useState<ImportFormat>("obsidian");
  const [importSpaceId, setImportSpaceId] = useState<string>("");
  const [conflictPolicy, setConflictPolicy] = useState<ImportConflictPolicy>("rename");
  const [importTagsRaw, setImportTagsRaw] = useState("");
  const [selectedImportFile, setSelectedImportFile] = useState<File | null>(null);
  const [textPayload, setTextPayload] = useState("");
  const [previewLoading, setPreviewLoading] = useState(false);
  const [commitLoading, setCommitLoading] = useState(false);
  const [rollbackLoading, setRollbackLoading] = useState(false);
  const [rolledBack, setRolledBack] = useState(false);
  const [previewResult, setPreviewResult] = useState<ImportPreviewResult | null>(null);
  const [commitResult, setCommitResult] = useState<ImportCommitResult | null>(null);

  const buildImportPayload = () => {
    const tags = parseCommaTags(importTagsRaw);
    const spaceOpt = importSpaceId ? asSpaceId(importSpaceId) : undefined;
    if (selectedImportFile) {
      return {
        format: importFormat,
        file: selectedImportFile,
        filename: selectedImportFile.name,
        targetSpaceId: spaceOpt,
        conflictPolicy,
        defaultTags: tags,
      };
    }
    return {
      format: importFormat,
      payloadText: textPayload,
      targetSpaceId: spaceOpt,
      conflictPolicy,
      defaultTags: tags,
    };
  };

  const handlePreviewImport = async (): Promise<void> => {
    if (!selectedImportFile && !textPayload.trim()) {
      showErrorToast(t("importHub.fileReadErrorToast"));
      return;
    }
    setPreviewLoading(true);
    try {
      const res = await client.importHub.preview(buildImportPayload());
      setPreviewResult(res);
      setImportStep("preview");
    } catch (err) {
      showErrorToast(t("importHub.previewFailedToast"), err);
    } finally {
      setPreviewLoading(false);
    }
  };

  const invalidateAfterImport = async (): Promise<void> => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "documents"] }),
      queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "spaces"] }),
      queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "audit-batches"] }),
      queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() }),
    ]);
  };

  const handleCommitImport = async (): Promise<void> => {
    setCommitLoading(true);
    setRolledBack(false);
    try {
      const res = await client.importHub.commit(buildImportPayload());
      setCommitResult(res);
      setImportStep("result");
      await invalidateAfterImport();
    } catch (err) {
      showErrorToast(t("importHub.commitFailedToast"), err);
    } finally {
      setCommitLoading(false);
    }
  };

  const handleRollbackBatch = async (): Promise<void> => {
    if (!commitResult) return;
    setRollbackLoading(true);
    try {
      const rolled = await client.auditLogs.rollbackBatch(commitResult.batchId, { force: true });
      if (rolled.rolledBackCount > 0 || rolled.conflicts.length === 0) {
        setRolledBack(true);
      }
      await invalidateAfterImport();
      notifyBatchRollbackOutcome(rolled, t, "importHub.rollbackSuccessToast");
    } catch (err) {
      showErrorToast(t("importHub.rollbackFailedToast"), err);
    } finally {
      setRollbackLoading(false);
    }
  };

  const formatLabels: Readonly<Record<ImportFormat, string>> = {
    obsidian: t("importHub.formatObsidian"),
    notion: t("importHub.formatNotion"),
    readwise: t("importHub.formatReadwise"),
    html: t("importHub.formatHtml"),
    docx: t("importHub.formatDocx"),
  };

  const formatHints: Readonly<Record<ImportFormat, string>> = {
    obsidian: t("importHub.formatObsidianHint"),
    notion: t("importHub.formatNotionHint"),
    readwise: t("importHub.formatReadwiseHint"),
    html: t("importHub.formatHtmlHint"),
    docx: t("importHub.formatDocxHint"),
  };

  const policyLabels: Readonly<Record<ImportConflictPolicy, string>> = {
    rename: t("importHub.policyRename"),
    skip: t("importHub.policySkip"),
    overwrite: t("importHub.policyOverwrite"),
  };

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
                importStep === stepId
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

      {importStep === "select" && (
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium text-foreground">
                {t("importHub.formatLabel")}
              </label>
              <Select<ImportFormat>
                onValueChange={(val) => val && setImportFormat(val)}
                value={importFormat}
              >
                <SelectTrigger size="sm">
                  <SelectValue>{formatLabels[importFormat]}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {IMPORT_FORMATS.map((fmt) => (
                    <SelectItem key={fmt} value={fmt}>
                      {formatLabels[fmt]}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              <p className="text-[11px] text-muted-foreground">{formatHints[importFormat]}</p>
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium text-foreground">
                {t("importHub.conflictPolicyLabel")}
              </label>
              <Select<ImportConflictPolicy>
                onValueChange={(val) => val && setConflictPolicy(val)}
                value={conflictPolicy}
              >
                <SelectTrigger size="sm">
                  <SelectValue>{policyLabels[conflictPolicy]}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {IMPORT_CONFLICT_POLICIES.map((pol) => (
                    <SelectItem key={pol} value={pol}>
                      {policyLabels[pol]}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium text-foreground">
                {t("importHub.targetSpaceLabel")}
              </label>
              <Select<string>
                onValueChange={(val) => setImportSpaceId(val ?? "")}
                value={importSpaceId}
              >
                <SelectTrigger size="sm">
                  <SelectValue>
                    {activeSpaces.find((s) => s.id === importSpaceId)?.name ??
                      t("importHub.defaultSpaceAuto")}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value="">{t("importHub.defaultSpaceAuto")}</SelectItem>
                  {activeSpaces.map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                      {s.name}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium text-foreground">
                {t("importHub.tagsLabel")}
              </label>
              <Input
                onChange={(e) => setImportTagsRaw(e.target.value)}
                placeholder={t("importHub.tagsPlaceholder")}
                size="sm"
                value={importTagsRaw}
              />
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <label className="text-xs font-medium text-foreground">
              {t("importHub.fileLabel")}
            </label>
            <input
              accept=".zip,.md,.markdown,.csv,.html,.htm,.docx"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0] ?? null;
                setSelectedImportFile(file);
                if (file && file.name.toLowerCase().endsWith(".docx")) {
                  setImportFormat("docx");
                }
              }}
              ref={importFileRef}
              type="file"
            />
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed border-border bg-muted/30 p-3">
              <Button
                onClick={() => importFileRef.current?.click()}
                size="xs"
                type="button"
                variant="outline"
              >
                <CloudUploadIcon />
                <span>{t("importHub.chooseFileBtn")}</span>
              </Button>
              <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                {selectedImportFile
                  ? t("importHub.selectedFile", { name: selectedImportFile.name })
                  : t("importHub.fileDropHint")}
              </span>
              {selectedImportFile && (
                <Button
                  aria-label={t("importHub.clearFileAria")}
                  onClick={() => {
                    setSelectedImportFile(null);
                    if (importFileRef.current) {
                      importFileRef.current.value = "";
                    }
                  }}
                  size="icon-xs"
                  type="button"
                  variant="ghost"
                >
                  <CloseIcon className="size-3.5" />
                </Button>
              )}
            </div>
          </div>

          {importFormat !== "docx" && (
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium text-foreground">
                {t("importHub.textPayloadLabel")}
              </label>
              <Textarea
                className="min-h-24 font-mono text-xs"
                onChange={(e) => setTextPayload(e.target.value)}
                placeholder={t("importHub.textPayloadPlaceholder")}
                value={textPayload}
              />
            </div>
          )}

          <div className="flex justify-end">
            <Button
              disabled={
                previewLoading ||
                (!selectedImportFile && (importFormat === "docx" || !textPayload.trim()))
              }
              loading={previewLoading}
              onClick={() => void handlePreviewImport()}
              size="sm"
              type="button"
            >
              {previewLoading ? t("importHub.previewingBtn") : t("importHub.previewBtn")}
            </Button>
          </div>
        </div>
      )}

      {importStep === "preview" && previewResult && (
        <BackupImportPreviewPanel
          commitLoading={commitLoading}
          onBack={() => setImportStep("select")}
          onCommit={() => void handleCommitImport()}
          previewResult={previewResult}
        />
      )}

      {importStep === "result" && commitResult && (
        <BackupImportResultPanel
          commitResult={commitResult}
          onReset={() => {
            setImportStep("select");
            setPreviewResult(null);
            setCommitResult(null);
            setSelectedImportFile(null);
            setTextPayload("");
            setRolledBack(false);
          }}
          onRollback={() => void handleRollbackBatch()}
          rollbackLoading={rollbackLoading}
          rolledBack={rolledBack}
        />
      )}
    </section>
  );
}
