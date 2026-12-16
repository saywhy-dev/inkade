import {
  IMPORT_CONFLICT_POLICIES,
  IMPORT_FORMATS,
  type ImportConflictPolicy,
  type ImportFormat,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Input,
  OptionalSelect,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  Textarea,
} from "@inkade/ui";
import { CloseIcon, CloudUploadIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useRef } from "react";

export interface ImportSourceFormProps {
  readonly activeSpaces: readonly Space[];
  readonly importFormat: ImportFormat;
  readonly onFormatChange: (next: ImportFormat) => void;
  readonly conflictPolicy: ImportConflictPolicy;
  readonly onConflictPolicyChange: (next: ImportConflictPolicy) => void;
  readonly importSpaceId: SpaceId | null;
  readonly onSpaceChange: (next: SpaceId | null) => void;
  readonly importTagsRaw: string;
  readonly onTagsChange: (next: string) => void;
  readonly selectedImportFile: File | null;
  readonly onFileChange: (file: File | null) => void;
  readonly textPayload: string;
  readonly onTextPayloadChange: (next: string) => void;
  readonly previewLoading: boolean;
  readonly onPreview: () => void;
}

interface ImportFileAndPayloadFieldsProps {
  readonly importFormat: ImportFormat;
  readonly selectedImportFile: File | null;
  readonly textPayload: string;
  readonly onFileChange: (file: File | null) => void;
  readonly onFormatChange: (next: ImportFormat) => void;
  readonly onTextPayloadChange: (next: string) => void;
}

function ImportFileAndPayloadFields({
  importFormat,
  selectedImportFile,
  textPayload,
  onFileChange,
  onFormatChange,
  onTextPayloadChange,
}: ImportFileAndPayloadFieldsProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const importFileRef = useRef<HTMLInputElement>(null);

  return (
    <>
      <div className="flex flex-col gap-2">
        <label className="text-xs font-medium text-foreground">{t("importHub.fileLabel")}</label>
        <input
          accept=".zip,.md,.markdown,.csv,.html,.htm,.docx"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0] ?? null;
            onFileChange(file);
            if (file && file.name.toLowerCase().endsWith(".docx")) {
              onFormatChange("docx");
            }
          }}
          ref={importFileRef}
          type="file"
        />
        <div
          className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed border-border bg-muted/30 p-3"
          data-dropzone="true"
        >
          <Button onClick={() => importFileRef.current?.click()} size="xs" type="button" variant="outline">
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
                onFileChange(null);
                if (importFileRef.current) importFileRef.current.value = "";
              }}
              size="icon-xs"
              type="button"
              variant="ghost"
            >
              <CloseIcon />
            </Button>
          )}
        </div>
      </div>

      {importFormat !== "docx" && (
        <div className="flex flex-col gap-1.5">
          <label className="text-xs font-medium text-foreground">{t("importHub.textPayloadLabel")}</label>
          <Textarea
            className="min-h-24 font-mono text-xs"
            onChange={(e) => onTextPayloadChange(e.target.value)}
            placeholder={t("importHub.textPayloadPlaceholder")}
            value={textPayload}
          />
        </div>
      )}
    </>
  );
}

interface ImportFormatAndPolicyRowProps {
  readonly importFormat: ImportFormat;
  readonly conflictPolicy: ImportConflictPolicy;
  readonly onFormatChange: (next: ImportFormat) => void;
  readonly onConflictPolicyChange: (next: ImportConflictPolicy) => void;
}

function ImportFormatAndPolicyRow({
  importFormat,
  conflictPolicy,
  onFormatChange,
  onConflictPolicyChange,
}: ImportFormatAndPolicyRowProps): React.ReactElement {
  const { t } = useInkadeTranslation();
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
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <div className="flex flex-col gap-1.5">
        <label className="text-xs font-medium text-foreground">{t("importHub.formatLabel")}</label>
        <Select<ImportFormat> onValueChange={(val) => val && onFormatChange(val)} value={importFormat}>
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
        <label className="text-xs font-medium text-foreground">{t("importHub.conflictPolicyLabel")}</label>
        <Select<ImportConflictPolicy>
          onValueChange={(val) => val && onConflictPolicyChange(val)}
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
  );
}

export function ImportSourceForm({
  activeSpaces,
  importFormat,
  onFormatChange,
  conflictPolicy,
  onConflictPolicyChange,
  importSpaceId,
  onSpaceChange,
  importTagsRaw,
  onTagsChange,
  selectedImportFile,
  onFileChange,
  textPayload,
  onTextPayloadChange,
  previewLoading,
  onPreview,
}: ImportSourceFormProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const spaceOptions = useMemo(
    () => activeSpaces.map((s) => ({ value: s.id, label: s.name })),
    [activeSpaces],
  );

  return (
    <div className="flex flex-col gap-4">
      <ImportFormatAndPolicyRow
        conflictPolicy={conflictPolicy}
        importFormat={importFormat}
        onConflictPolicyChange={onConflictPolicyChange}
        onFormatChange={onFormatChange}
      />

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <label className="text-xs font-medium text-foreground">{t("importHub.targetSpaceLabel")}</label>
          <OptionalSelect<SpaceId>
            ariaLabel={t("importHub.targetSpaceLabel")}
            emptyLabel={t("importHub.defaultSpaceAuto")}
            onValueChange={onSpaceChange}
            options={spaceOptions}
            size="sm"
            value={importSpaceId}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <label className="text-xs font-medium text-foreground">{t("importHub.tagsLabel")}</label>
          <Input
            onChange={(e) => onTagsChange(e.target.value)}
            placeholder={t("importHub.tagsPlaceholder")}
            size="sm"
            value={importTagsRaw}
          />
        </div>
      </div>

      <ImportFileAndPayloadFields
        importFormat={importFormat}
        onFileChange={onFileChange}
        onFormatChange={onFormatChange}
        onTextPayloadChange={onTextPayloadChange}
        selectedImportFile={selectedImportFile}
        textPayload={textPayload}
      />

      <div className="flex justify-end">
        <Button
          disabled={previewLoading || (!selectedImportFile && (importFormat === "docx" || !textPayload.trim()))}
          loading={previewLoading}
          onClick={onPreview}
          size="sm"
          type="button"
        >
          {previewLoading ? t("importHub.previewingBtn") : t("importHub.previewBtn")}
        </Button>
      </div>
    </div>
  );
}
