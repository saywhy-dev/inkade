import {
  formatPropertyScalar,
  parseTagListInput,
  type DocumentId,
  type DocumentSummary,
  type PropertyFieldDefinition,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { DatePicker, Input, OptionalSelect, PropertyOptionPill, StatusDot, Switch } from "@inkade/ui";
import { ExternalLinkIcon } from "@inkade/ui/icons";
import type React from "react";
import { useCallback, useEffect, useState } from "react";
import { isImeReactKeyEvent, useSaveFlushHandler } from "../../../lib/shortcuts.ts";
import { formatTimestamp } from "../../shell/dates.ts";
import { SchemaFieldReadonlyValue } from "./SchemaFieldReadonlyValue.tsx";
import { SchemaRelationDocControl } from "./SchemaRelationDocControl.tsx";

export interface SchemaTypedFieldControlProps {
  readonly field: PropertyFieldDefinition;
  readonly value: unknown;
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly readOnly?: boolean | undefined;
  readonly onChangeValue: (next: unknown) => void;
  readonly onOpenDocument?: ((docId: DocumentId) => void) | undefined;
}

type SchemaFieldTranslate = ReturnType<typeof useInkadeTranslation>["t"];

interface SchemaFieldRenderContext {
  readonly field: PropertyFieldDefinition;
  readonly value: unknown;
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly onChangeValue: (next: unknown) => void;
  readonly onOpenDocument?: ((docId: DocumentId) => void) | undefined;
  readonly t: SchemaFieldTranslate;
}

function SelectFieldControl({ field, value, onChangeValue, t }: SchemaFieldRenderContext): React.ReactElement {
  const strVal = typeof value === "string" && value.length > 0 ? value : null;
  const hasKnownOption = strVal ? field.options.some((o) => o.value === strVal) : true;
  const options = [
    ...field.options.map((opt) => ({
      value: opt.value,
      label: <PropertyOptionPill color={opt.color} label={opt.label} />,
    })),
    ...(!hasKnownOption && strVal ? [{ value: strVal, label: strVal }] : []),
  ];

  return (
    <OptionalSelect<string>
      ariaLabel={field.label}
      className="h-7 min-w-0 flex-1 text-xs"
      emptyLabel={t("schema.selectOptionPlaceholder")}
      onValueChange={(nextVal) => onChangeValue(nextVal ?? undefined)}
      options={options}
      size="sm"
      value={strVal}
    />
  );
}

function MultiSelectFieldControl({ field, value, onChangeValue, t }: SchemaFieldRenderContext): React.ReactElement {
  const selectedValues = Array.isArray(value) ? value.map(formatPropertyScalar) : [];
  const selectedSet = new Set(selectedValues);
  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-1">
      {field.options.map((opt) => {
        const active = selectedSet.has(opt.value);
        return (
          <button
            className={`cursor-pointer rounded-md transition-opacity ${
              active ? "opacity-100" : "opacity-45 hover:opacity-80"
            }`}
            key={opt.value}
            onClick={() => {
              const next = active
                ? selectedValues.filter((v) => v !== opt.value)
                : [...selectedValues, opt.value];
              onChangeValue(next.length > 0 ? next : undefined);
            }}
            type="button"
          >
            <PropertyOptionPill color={opt.color} label={opt.label} />
          </button>
        );
      })}
      {field.options.length === 0 && (
        <Input
          className="h-7 min-w-0 flex-1 text-xs"
          defaultValue={selectedValues.join(", ")}
          onBlur={(e) => {
            const parts = parseTagListInput(e.target.value);
            onChangeValue(parts.length > 0 ? parts : undefined);
          }}
          placeholder={t("schema.addTagOptionPlaceholder")}
          size="sm"
        />
      )}
    </div>
  );
}

function CheckboxFieldControl({ value, onChangeValue, t }: SchemaFieldRenderContext): React.ReactElement {
  const checked = Boolean(value);
  return (
    <div className="flex items-center gap-2">
      <span className="text-[11px] text-muted-foreground">
        {checked ? t("schema.checkboxEnabled") : t("schema.checkboxDisabled")}
      </span>
      <Switch checked={checked} onCheckedChange={(next) => onChangeValue(next)} />
    </div>
  );
}

function DateFieldControl({ field, value, onChangeValue }: SchemaFieldRenderContext): React.ReactElement {
  const dateVal = typeof value === "string" && value.trim() ? formatTimestamp(value, { variant: "iso-date" }) : "";
  return (
    <DatePicker
      ariaLabel={field.label}
      className="w-36"
      onChange={(nextDate) => onChangeValue(nextDate ? nextDate : undefined)}
      size="xs"
      value={dateVal}
    />
  );
}

function useSchemaFieldDraft(committed: string) {
  const [draft, setDraft] = useState(committed);
  useEffect(() => {
    setDraft(committed);
  }, [committed]);
  return { draft, setDraft, dirty: draft !== committed };
}

function UnsavedValueDot({ label }: { readonly label: string }): React.ReactElement {
  return (
    <StatusDot
      data-testid="schema-field-dirty"
      size="xs"
      title={label}
      tone="warning"
    />
  );
}

function NumberFieldControl({ field, value, onChangeValue, t }: SchemaFieldRenderContext): React.ReactElement {
  const committed = typeof value === "number" ? String(value) : typeof value === "string" ? value : "";
  const { draft, setDraft, dirty } = useSchemaFieldDraft(committed);
  const commit = useCallback((): void => {
    const raw = draft.trim();
    if (!raw) {
      onChangeValue(undefined);
      return;
    }
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) {
      onChangeValue(parsed);
    } else {
      setDraft(committed);
    }
  }, [committed, draft, onChangeValue, setDraft]);
  useSaveFlushHandler(() => {
    if (dirty) commit();
  }, dirty);
  return (
    <div className="flex items-center gap-1">
      <Input
        aria-invalid={dirty}
        className="h-7 w-24 text-right font-mono text-xs tabular-nums"
        onBlur={commit}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || isImeReactKeyEvent(event)) return;
          event.preventDefault();
          event.currentTarget.blur();
        }}
        size="sm"
        type="number"
        value={draft}
      />
      {dirty ? <UnsavedValueDot label={t("schema.unsavedValueHint")} /> : null}
      {field.numberUnit && <span className="text-[11px] text-muted-foreground">{field.numberUnit}</span>}
    </div>
  );
}

function UrlFieldControl({ value, onChangeValue, t }: SchemaFieldRenderContext): React.ReactElement {
  const committed = typeof value === "string" ? value : "";
  const { draft, setDraft, dirty } = useSchemaFieldDraft(committed);
  const commit = useCallback((): void => {
    const trimmed = draft.trim();
    setDraft(trimmed);
    onChangeValue(trimmed || undefined);
  }, [draft, onChangeValue, setDraft]);
  useSaveFlushHandler(() => {
    if (dirty) commit();
  }, dirty);
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      <Input
        aria-invalid={dirty}
        className="h-7 min-w-0 flex-1 text-xs"
        onBlur={commit}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || isImeReactKeyEvent(event)) return;
          event.preventDefault();
          event.currentTarget.blur();
        }}
        placeholder={t("schema.types.url")}
        size="sm"
        type="url"
        value={draft}
      />
      {dirty ? <UnsavedValueDot label={t("schema.unsavedValueHint")} /> : null}
      {committed && (
        <a
          aria-label={t("schema.urlOpenLink")}
          className="inline-flex size-6 shrink-0 items-center justify-center rounded border border-border/70 text-primary hover:bg-accent"
          href={committed}
          rel="noreferrer noopener"
          target="_blank"
          title={t("schema.urlOpenLink")}
        >
          <ExternalLinkIcon className="size-3" />
        </a>
      )}
    </div>
  );
}

function TextFieldControl({ value, onChangeValue, t }: SchemaFieldRenderContext): React.ReactElement {
  const committed = formatPropertyScalar(value);
  const { draft, setDraft, dirty } = useSchemaFieldDraft(committed);
  const commit = useCallback((): void => {
    const trimmed = draft.trim();
    setDraft(trimmed);
    onChangeValue(trimmed || undefined);
  }, [draft, onChangeValue, setDraft]);
  useSaveFlushHandler(() => {
    if (dirty) commit();
  }, dirty);
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      <Input
        aria-invalid={dirty}
        className="h-7 min-w-0 flex-1 text-xs"
        onBlur={commit}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || isImeReactKeyEvent(event)) return;
          event.preventDefault();
          event.currentTarget.blur();
        }}
        size="sm"
        value={draft}
      />
      {dirty ? <UnsavedValueDot label={t("schema.unsavedValueHint")} /> : null}
    </div>
  );
}

const SCHEMA_FIELD_CONTROL_MAP: Readonly<
  Record<PropertyFieldDefinition["type"], (ctx: SchemaFieldRenderContext) => React.ReactElement>
> = {
  select: SelectFieldControl,
  multi_select: MultiSelectFieldControl,
  checkbox: CheckboxFieldControl,
  date: DateFieldControl,
  number: NumberFieldControl,
  url: UrlFieldControl,
  text: TextFieldControl,
  relation_doc: ({ field, value, workspaceDocs, onChangeValue, onOpenDocument }) => (
    <SchemaRelationDocControl
      field={field}
      onChangeValue={onChangeValue}
      onOpenDocument={onOpenDocument}
      value={value}
      workspaceDocs={workspaceDocs}
    />
  ),
};

/** Renders a typed Space Schema property editor/display control inside the Document Inspector. */
export function SchemaTypedFieldControl({
  field,
  value,
  workspaceDocs,
  readOnly = false,
  onChangeValue,
  onOpenDocument,
}: SchemaTypedFieldControlProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  if (readOnly) {
    return (
      <SchemaFieldReadonlyValue
        field={field}
        onOpenDocument={onOpenDocument}
        value={value}
        workspaceDocs={workspaceDocs}
      />
    );
  }

  const renderControl = SCHEMA_FIELD_CONTROL_MAP[field.type] ?? TextFieldControl;
  return renderControl({ field, value, workspaceDocs, onChangeValue, onOpenDocument, t });
}
