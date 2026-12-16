import {
  PROPERTY_FIELD_TYPES,
  type PropertyFieldType,
  type PropertyNumberFormat,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  cn,
  Input,
  PropertyOptionPill,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  Switch,
  Textarea,
} from "@inkade/ui";
import { GripVerticalIcon, TrashIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { bindPragmaticDraggable, bindPragmaticDropTarget } from "../../shared/pragmatic-dnd.ts";
import {
  NUMBER_FORMAT_VALUES,
  parseOptionsLines,
  trySanitizeFieldKey,
  type EditableFieldDraft,
} from "./schema-draft-utils.ts";

export interface SchemaFieldRowProps {
  readonly draft: EditableFieldDraft;
  readonly error?: string | undefined;
  readonly index: number;
  readonly readOnly: boolean;
  readonly typeLabels: Readonly<Record<PropertyFieldType, string>>;
  readonly onChange: (next: EditableFieldDraft) => void;
  readonly onRemove: () => void;
  readonly onReorder: (fromIndex: number, toIndex: number) => void;
}

function resolveSchemaRowBorderClass(error: string | undefined, dragOver: boolean): string {
  if (error) return "border-destructive/70";
  if (dragOver) return "border-primary bg-brand-subtle/30";
  return "border-border/80";
}

function SchemaFieldTypeOptions({
  draft,
  readOnly,
  onChange,
}: {
  readonly draft: EditableFieldDraft;
  readonly readOnly: boolean;
  readonly onChange: (next: EditableFieldDraft) => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const parsedOptions = useMemo(
    () =>
      draft.type === "select" || draft.type === "multi_select"
        ? parseOptionsLines(draft.optionsText)
        : [],
    [draft.optionsText, draft.type],
  );

  if (draft.type === "number") {
    return (
      <div className="grid grid-cols-1 gap-2 pl-6 sm:grid-cols-2">
        <Select<PropertyNumberFormat>
          disabled={readOnly}
          onValueChange={(val) => {
            if (val) onChange({ ...draft, numberFormat: val });
          }}
          value={draft.numberFormat}
        >
          <SelectTrigger size="sm">
            <SelectValue>{draft.numberFormat}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {NUMBER_FORMAT_VALUES.map((fmt) => (
              <SelectItem key={fmt} value={fmt}>
                {fmt}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        <Input
          disabled={readOnly}
          onChange={(e) => onChange({ ...draft, numberUnit: e.target.value })}
          placeholder={t("schema.fieldUnitPlaceholder")}
          size="sm"
          value={draft.numberUnit}
        />
      </div>
    );
  }

  if (draft.type === "select" || draft.type === "multi_select") {
    return (
      <div className="flex flex-col gap-1.5 pl-6">
        <span className="text-[11px] text-muted-foreground">{t("schema.fieldOptionsLabel")}</span>
        <Textarea
          className="min-h-16 font-mono text-xs"
          disabled={readOnly}
          onChange={(e) => onChange({ ...draft, optionsText: e.target.value })}
          value={draft.optionsText}
        />
        {parsedOptions.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {parsedOptions.map((opt) => (
              <PropertyOptionPill color={opt.color} key={opt.value} label={opt.label} />
            ))}
          </div>
        )}
      </div>
    );
  }

  return null;
}

function SchemaFieldVisibilitySwitches({
  draft,
  readOnly,
  onChange,
}: {
  readonly draft: EditableFieldDraft;
  readonly readOnly: boolean;
  readonly onChange: (next: EditableFieldDraft) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <div className="flex flex-wrap items-center gap-4 pl-6 text-xs text-muted-foreground">
      <label className="inline-flex cursor-pointer items-center gap-1.5">
        <Switch
          checked={draft.showInTable}
          disabled={readOnly}
          onCheckedChange={(checked) => onChange({ ...draft, showInTable: checked })}
        />
        <span>{t("schema.showInTableLabel")}</span>
      </label>
      <label className="inline-flex cursor-pointer items-center gap-1.5">
        <Switch
          checked={draft.showInCard}
          disabled={readOnly}
          onCheckedChange={(checked) => onChange({ ...draft, showInCard: checked })}
        />
        <span>{t("schema.showInCardLabel")}</span>
      </label>
      <label className="inline-flex cursor-pointer items-center gap-1.5">
        <Switch
          checked={draft.requiredByAgent}
          disabled={readOnly}
          onCheckedChange={(checked) => onChange({ ...draft, requiredByAgent: checked })}
        />
        <span>{t("schema.requiredByAgentLabel")}</span>
      </label>
    </div>
  );
}

export interface SchemaRowDragBinding {
  readonly element: HTMLDivElement;
  readonly dragHandle: HTMLButtonElement;
  readonly getInitialData: () => Record<string, unknown>;
}

/** Only the real grip element may start a row drag; inputs/switches stay interactive. */
export function buildSchemaRowDragBinding({
  rowEl,
  handleEl,
  index,
}: {
  readonly rowEl: HTMLDivElement | null;
  readonly handleEl: HTMLButtonElement | null;
  readonly index: number;
}): SchemaRowDragBinding | null {
  if (!rowEl || !handleEl) return null;
  return {
    element: rowEl,
    dragHandle: handleEl,
    getInitialData: () => ({ type: "schema-field-row", index }),
  };
}

function useSchemaFieldRowDnd(args: {
  readonly rowRef: React.RefObject<HTMLDivElement | null>;
  readonly handleRef: React.RefObject<HTMLButtonElement | null>;
  readonly index: number;
  readonly readOnly: boolean;
  readonly onReorder: (fromIndex: number, toIndex: number) => void;
}): boolean {
  const { rowRef, handleRef, index, readOnly, onReorder } = args;
  const [dragOver, setDragOver] = useState(false);

  useEffect(() => {
    const rowEl = rowRef.current;
    const handleEl = handleRef.current;
    if (!rowEl || readOnly) return;
    const binding = buildSchemaRowDragBinding({ rowEl, handleEl, index });
    const cleanDrag = binding ? bindPragmaticDraggable(binding) : undefined;
    const cleanDrop = bindPragmaticDropTarget({
      element: rowEl,
      canDrop: ({ sourceData }) =>
        sourceData.type === "schema-field-row" && sourceData.index !== index,
      onDragEnter: () => setDragOver(true),
      onDragLeave: () => setDragOver(false),
      onDrop: ({ sourceData }) => {
        setDragOver(false);
        const fromIdx = Number(sourceData.index);
        if (Number.isInteger(fromIdx) && fromIdx !== index) onReorder(fromIdx, index);
      },
    });
    return () => {
      cleanDrag?.();
      cleanDrop();
    };
  }, [handleRef, index, onReorder, readOnly, rowRef]);

  return dragOver;
}

export function SchemaFieldRow({
  draft,
  error,
  index,
  readOnly,
  typeLabels,
  onChange,
  onRemove,
  onReorder,
}: SchemaFieldRowProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const rowRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<HTMLButtonElement>(null);
  const dragOver = useSchemaFieldRowDnd({ rowRef, handleRef, index, readOnly, onReorder });

  return (
    <div
      className={cn(
        "flex flex-col gap-2.5 rounded-xl border bg-background p-3 transition-colors",
        resolveSchemaRowBorderClass(error, dragOver),
      )}
      ref={rowRef}
    >
      <div className="flex flex-wrap items-center gap-2">
        {!readOnly && (
          <Button
            aria-label={t("schema.dragReorderAria")}
            className="cursor-grab text-muted-foreground active:cursor-grabbing"
            ref={handleRef}
            size="icon-xs"
            type="button"
            variant="ghost"
          >
            <GripVerticalIcon />
          </Button>
        )}

        <div className="grid min-w-0 flex-1 grid-cols-1 gap-2 sm:grid-cols-3">
          <Input
            aria-invalid={Boolean(error && !draft.label.trim())}
            aria-label={t("schema.fieldLabelLabel")}
            disabled={readOnly}
            onChange={(e) => onChange({ ...draft, label: e.target.value })}
            placeholder={t("schema.fieldLabelPlaceholder")}
            size="sm"
            value={draft.label}
          />
          <Input
            aria-invalid={Boolean(error && !trySanitizeFieldKey(draft.key))}
            aria-label={t("schema.fieldKeyLabel")}
            className="font-mono text-xs"
            disabled={readOnly}
            onChange={(e) => onChange({ ...draft, key: e.target.value })}
            placeholder={t("schema.fieldKeyPlaceholder")}
            size="sm"
            value={draft.key}
          />
          <Select<PropertyFieldType>
            disabled={readOnly}
            onValueChange={(nextType) => {
              if (nextType) onChange({ ...draft, type: nextType });
            }}
            value={draft.type}
          >
            <SelectTrigger aria-label={t("schema.fieldTypeLabel")} size="sm">
              <SelectValue>{typeLabels[draft.type]}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {PROPERTY_FIELD_TYPES.map((fieldType) => (
                <SelectItem key={fieldType} value={fieldType}>
                  {typeLabels[fieldType]}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>

        {!readOnly && (
          <Button
            aria-label={t("schema.removeFieldAria", { key: draft.key || draft.label })}
            onClick={onRemove}
            size="icon-xs"
            type="button"
            variant="ghost"
          >
            <TrashIcon className="size-3.5 text-destructive-text" />
          </Button>
        )}
      </div>

      <SchemaFieldTypeOptions draft={draft} onChange={onChange} readOnly={readOnly} />
      <SchemaFieldVisibilitySwitches draft={draft} onChange={onChange} readOnly={readOnly} />
      {error && (
        <p className="pl-6 text-xs text-destructive-text" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
