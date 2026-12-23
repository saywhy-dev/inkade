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
  cn,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  TagChipsInput,
  Textarea,
} from "@inkade/ui";
import { CloseIcon, CloudUploadIcon } from "@inkade/ui/icons";
import type React from "react";
import { useRef, useState } from "react";
import { SpacePicker } from "../../../features/shell/pickers/SpacePicker.tsx";

export interface ImportSourceFormProps {
  readonly activeSpaces: readonly Space[];
  readonly importFormat: ImportFormat;
  readonly onFormatChange: (next: ImportFormat) => void;
  readonly conflictPolicy: ImportConflictPolicy;
  readonly onConflictPolicyChange: (next: ImportConflictPolicy) => void;
  readonly importSpaceId: SpaceId | null;
  readonly onSpaceChange: (next: SpaceId | null) => void;
  readonly importTags: readonly string[];
  readonly onTagsChange: (next: readonly string[]) => void;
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
  const [dragging, setDragging] = useState(false);

  const applyPickedFile = (file: File | null): void => {
    onFileChange(file);
    if (file && file.name.toLowerCase().endsWith(".docx")) {
      onFormatChange("docx");
    }
  };

  return (
    <>
      <div className="flex flex-col gap-2">
        <label className="text-xs font-medium text-foreground">{t("importHub.fileLabel")}</label>
        <input
          accept=".zip,.md,.markdown,.csv,.html,.htm,.docx"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0] ?? null;
            e.target.value = "";
            applyPickedFile(file);
          }}
          ref={importFileRef}
          type="file"
        />
        <div
          className={cn(
            "flex flex-wrap items-center gap-2 rounded-lg border border-dashed p-3 transition-colors",
            dragging ? "border-primary bg-primary/8" : "border-border bg-muted/30",
          )}
          data-dragging={dragging ? "true" : undefined}
          data-dropzone="true"
          onDragLeave={(e) => {
            if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
            setDragging(false);
          }}
          onDragOver={(e) => {
            e.preventDefault();
            if (!dragging) setDragging(true);
          }}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            const file = e.dataTransfer.files?.[0] ?? null;
            if (file) applyPickedFile(file);
          }}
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

      {importFormat !== IMPORT_FORMATS.byKey.Docx && (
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
            {IMPORT_FORMATS.values.map((fmt) => (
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
            {IMPORT_CONFLICT_POLICIES.values.map((pol) => (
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
  importTags,
  onTagsChange,
  selectedImportFile,
  onFileChange,
  textPayload,
  onTextPayloadChange,
  previewLoading,
  onPreview,
}: ImportSourceFormProps): React.ReactElement {
  const { t } = useInkadeTranslation();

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
          <SpacePicker
            allowClear
            ariaLabel={t("importHub.targetSpaceLabel")}
            clearLabel={t("importHub.defaultSpaceAuto")}
            onChange={onSpaceChange}
            spaces={activeSpaces}
            value={importSpaceId}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <label className="text-xs font-medium text-foreground">{t("importHub.tagsLabel")}</label>
          <TagChipsInput
            onChange={onTagsChange}
            placeholder={t("importHub.tagsPlaceholder")}
            tags={importTags}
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
          disabled={previewLoading || (!selectedImportFile && (importFormat === IMPORT_FORMATS.byKey.Docx || !textPayload.trim()))}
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
