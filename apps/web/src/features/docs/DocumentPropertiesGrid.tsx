import {
  INTERNAL_HIDDEN_PROPERTY_KEYS,
  type DocumentId,
  type DocumentRecord,
  type DocumentSummary,
  type PropertyFieldDefinition,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, GridDisclosure, Input, Skeleton, StatusDot, cn } from "@inkade/ui";
import { ChevronDownIcon, ChevronRightIcon, CloseIcon, PlusIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useRef, useState } from "react";
import { getPropertyPresets } from "../shell/typed-properties.ts";
import { isImeReactKeyEvent } from "../../lib/shortcuts.ts";
import { SchemaTypedFieldControl } from "./inspector/SchemaTypedFieldControl.tsx";
import { getMissingRequiredSchemaFields, isSchemaFieldValueMissing } from "./inspector/helpers.ts";

export interface DocumentPropertiesGridProps {
  readonly doc: DocumentRecord;
  readonly schemaFields: readonly PropertyFieldDefinition[];
  readonly schemaLoading?: boolean | undefined;
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly isReadOnly: boolean;
  readonly addComposerOpen: boolean;
  readonly onAddComposerOpenChange: (open: boolean) => void;
  readonly onUpdateProps: (next: Record<string, unknown> | null) => void;
  readonly onOpenDocument?: ((docId: DocumentId) => void) | undefined;
}

type PropertyGridRow =
  | { readonly kind: "schema"; readonly key: string; readonly field: PropertyFieldDefinition; readonly missingRequired: boolean }
  | { readonly kind: "custom"; readonly key: string; readonly value: unknown };

function buildPropertyGridRows(
  doc: DocumentRecord,
  schemaFields: readonly PropertyFieldDefinition[],
  schemaPropKeys: ReadonlySet<string>,
): readonly PropertyGridRow[] {
  const schemaRows: PropertyGridRow[] = schemaFields
    .map((field) => ({
      kind: "schema" as const,
      key: field.key,
      field,
      missingRequired: Boolean(field.requiredByAgent && isSchemaFieldValueMissing(field, doc.properties)),
    }))
    .sort((a, b) => Number(b.missingRequired) - Number(a.missingRequired));
  const customRows: PropertyGridRow[] = Object.entries(doc.properties ?? {})
    .filter(([key, value]) => !INTERNAL_HIDDEN_PROPERTY_KEYS.has(key) && !schemaPropKeys.has(key) && value !== undefined && value !== null)
    .map(([key, value]) => ({ kind: "custom", key, value }));
  return [...schemaRows, ...customRows];
}

const RESERVED_PROTOTYPE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function isReservedPropertyKey(key: string): boolean {
  return INTERNAL_HIDDEN_PROPERTY_KEYS.has(key) || RESERVED_PROTOTYPE_KEYS.has(key);
}

function formatPropertyDisplayValue(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value) ?? "";
}

function parseEditedPropertyValue(previousValue: unknown, rawText: string): unknown {
  const trimmed = rawText.trim();
  if (!trimmed) return "";
  if (previousValue !== null && typeof previousValue === "object") {
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        return JSON.parse(trimmed) as unknown;
      } catch {
        return trimmed;
      }
    }
  }
  return trimmed;
}

function CustomPropertyRowValue({
  propKey,
  value,
  docProperties,
  isReadOnly,
  editingKey,
  editingVal,
  setEditingKey,
  setEditingVal,
  onUpdateSingleProperty,
  onUpdateProps,
}: {
  readonly propKey: string;
  readonly value: unknown;
  readonly docProperties: Record<string, unknown> | null | undefined;
  readonly isReadOnly: boolean;
  readonly editingKey: string | null;
  readonly editingVal: string;
  readonly setEditingKey: (key: string | null) => void;
  readonly setEditingVal: (val: string) => void;
  readonly onUpdateSingleProperty: (key: string, nextValue: unknown) => void;
  readonly onUpdateProps: (next: Record<string, unknown> | null) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const displayVal = formatPropertyDisplayValue(value);
  const isEditing = !isReadOnly && editingKey === propKey;
  const cancelledRef = useRef(false);

  return (
    <div className="relative flex min-w-0 items-center">
      {isEditing ? (
        <Input
          autoFocus
          className="h-6 min-w-0 flex-1 pr-6 text-xs font-medium"
          onBlur={() => {
            if (cancelledRef.current) {
              cancelledRef.current = false;
              return;
            }
            const nextVal = editingVal.trim();
            if (nextVal !== displayVal) {
              onUpdateSingleProperty(propKey, parseEditedPropertyValue(value, nextVal));
            }
            setEditingKey(null);
          }}
          onChange={(e) => setEditingVal(e.target.value)}
          onKeyDown={(e) => {
            if (isImeReactKeyEvent(e)) return;
            if (e.key === "Enter") {
              e.preventDefault();
              cancelledRef.current = false;
              e.currentTarget.blur();
            } else if (e.key === "Escape") {
              e.preventDefault();
              cancelledRef.current = true;
              setEditingKey(null);
            }
          }}
          placeholder={t("document.propertyValueEmptyPlaceholder")}
          size="xs"
          type="text"
          value={editingVal}
        />
      ) : (
        <button
          className="min-w-0 flex-1 cursor-text truncate rounded px-1.5 py-0.5 text-left font-medium text-foreground transition-colors hover:bg-accent/55"
          disabled={isReadOnly}
          onClick={() => {
            if (isReadOnly) return;
            cancelledRef.current = false;
            setEditingKey(propKey);
            setEditingVal(displayVal);
          }}
          type="button"
        >
          {displayVal || (
            <span className="font-normal text-muted-foreground/60">
              {t("document.propertyValueEmptyPlaceholder")}
            </span>
          )}
        </button>
      )}
      {!isReadOnly ? (
        <Button
          aria-label={t("document.removePropertyAria", { key: propKey })}
          className="absolute right-0 top-1/2 z-10 size-5 -translate-y-1/2 bg-gradient-to-l from-background via-background/95 to-transparent opacity-100 transition-opacity duration-[var(--duration-quick)] hover:text-destructive-text focus-visible:pointer-events-auto focus-visible:opacity-100 md:pointer-events-none md:opacity-0 md:group-hover/prop:pointer-events-auto md:group-hover/prop:opacity-100 md:group-focus-within/prop:pointer-events-auto md:group-focus-within/prop:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100"
          onClick={() => {
            cancelledRef.current = true;
            setEditingKey(null);
            const next = { ...(docProperties ?? {}) };
            delete next[propKey];
            onUpdateProps(Object.keys(next).length > 0 ? next : null);
          }}
          onMouseDown={(e) => e.preventDefault()}
          size="icon-xs"
          type="button"
          variant="ghost"
        >
          <CloseIcon />
        </Button>
      ) : null}
    </div>
  );
}

function PropertyGridRowView({
  row,
  doc,
  workspaceDocs,
  isReadOnly,
  editingKey,
  editingVal,
  setEditingKey,
  setEditingVal,
  onUpdateSingleProperty,
  onUpdateProps,
  onOpenDocument,
}: {
  readonly row: PropertyGridRow;
  readonly doc: DocumentRecord;
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly isReadOnly: boolean;
  readonly editingKey: string | null;
  readonly editingVal: string;
  readonly setEditingKey: (key: string | null) => void;
  readonly setEditingVal: (val: string) => void;
  readonly onUpdateSingleProperty: (key: string, nextValue: unknown) => void;
  readonly onUpdateProps: (next: Record<string, unknown> | null) => void;
  readonly onOpenDocument?: ((docId: DocumentId) => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  if (row.kind === "schema") {
    const { field, missingRequired } = row;
    return (
      <div className="group/prop grid grid-cols-[minmax(6rem,8.5rem)_minmax(0,1fr)] items-center gap-x-3 py-0.5 text-xs" data-testid={`schema-prop-${field.key}`}>
        <span className="inline-flex min-w-0 items-center gap-1.5 text-muted-foreground" title={field.label}>
          {missingRequired ? (
            <StatusDot aria-label={t("schema.requiredBadge")} data-testid={`prop-required-dot-${field.key}`} size="xs" title={t("schema.requiredBadge")} tone="warning" />
          ) : null}
          <span className={cn("truncate", missingRequired && "text-warning-text")}>{field.label}</span>
        </span>
        <div className="flex min-w-0 items-center">
          <SchemaTypedFieldControl field={field} onChangeValue={(next) => onUpdateSingleProperty(field.key, next)} onOpenDocument={onOpenDocument} readOnly={isReadOnly} value={doc.properties?.[field.key]} workspaceDocs={workspaceDocs} />
        </div>
      </div>
    );
  }
  return (
    <div className="group/prop grid grid-cols-[minmax(6rem,8.5rem)_minmax(0,1fr)] items-center gap-x-3 py-0.5 text-xs" data-testid={`custom-prop-${row.key}`}>
      <span className="truncate font-mono text-[11px] text-muted-foreground" title={row.key}>{row.key}</span>
      <CustomPropertyRowValue
        docProperties={doc.properties}
        editingKey={editingKey}
        editingVal={editingVal}
        isReadOnly={isReadOnly}
        onUpdateProps={onUpdateProps}
        onUpdateSingleProperty={onUpdateSingleProperty}
        propKey={row.key}
        setEditingKey={setEditingKey}
        setEditingVal={setEditingVal}
        value={row.value}
      />
    </div>
  );
}

function DocumentPropertyAddForm({
  availablePresets,
  onSelectPreset,
  onSubmitNewProp,
  onCancel,
}: {
  readonly availablePresets: ReturnType<typeof getPropertyPresets>;
  readonly onSelectPreset: (key: string, suggested: string) => void;
  readonly onSubmitNewProp: (key: string, value: string) => void;
  readonly onCancel: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [newPropKey, setNewPropKey] = useState("");
  const [newPropValue, setNewPropValue] = useState("");
  const [newPropKeyError, setNewPropKeyError] = useState<string | null>(null);

  return (
    <form
      className="mt-1 flex flex-col gap-1.5 rounded-md border border-border/50 bg-muted/20 p-2"
      data-testid="doc-props-add-form"
      noValidate
      onKeyDown={(e) => {
        if (e.key === "Enter" && isImeReactKeyEvent(e)) e.preventDefault();
      }}
      onSubmit={(e) => {
        e.preventDefault();
        const k = newPropKey.trim();
        if (!k) {
          setNewPropKeyError(t("validation.required"));
          return;
        }
        if (isReservedPropertyKey(k)) {
          setNewPropKeyError(t("templateEditor.propertyKeyReserved"));
          return;
        }
        onSubmitNewProp(k, newPropValue.trim());
        setNewPropKey("");
        setNewPropValue("");
        setNewPropKeyError(null);
      }}
    >
      {availablePresets.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1">
          {availablePresets.map((preset) => (
            <Button
              key={preset.key}
              onClick={() => {
                const suggested = preset.suggestedValues?.[0] ?? "";
                onSelectPreset(preset.key, suggested);
              }}
              size="xs"
              type="button"
              variant="ghost"
            >
              <PlusIcon className="size-3" />
              {t(preset.labelKey)}
            </Button>
          ))}
        </div>
      ) : null}
      <div className="flex flex-wrap items-start gap-1.5 sm:flex-nowrap">
        <div className="flex w-1/3 min-w-36 max-w-56 flex-col gap-1">
          <Input
            aria-invalid={newPropKeyError ? true : undefined}
            autoFocus
            className="h-7 w-full text-xs"
            onChange={(e) => {
              setNewPropKey(e.target.value);
              if (newPropKeyError) setNewPropKeyError(null);
            }}
            placeholder={t("document.propertyKeyPlaceholder")}
            size="sm"
            value={newPropKey}
          />
          {newPropKeyError ? <p className="text-[11px] text-destructive-text">{newPropKeyError}</p> : null}
        </div>
        <Input
          className="h-7 min-w-0 flex-1 text-xs"
          onChange={(e) => setNewPropValue(e.target.value)}
          placeholder={t("document.propertyValuePlaceholder")}
          size="sm"
          value={newPropValue}
        />
        <Button size="xs" type="submit" variant="default">{t("common.add")}</Button>
        <Button onClick={onCancel} size="xs" type="button" variant="ghost">{t("common.cancel")}</Button>
      </div>
    </form>
  );
}

export function DocumentPropertiesGrid({
  doc,
  schemaFields,
  schemaLoading = false,
  workspaceDocs,
  isReadOnly,
  addComposerOpen,
  onAddComposerOpenChange,
  onUpdateProps,
  onOpenDocument,
}: DocumentPropertiesGridProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const [expanded, setExpanded] = useState(false);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editingVal, setEditingVal] = useState("");

  const schemaPropKeys = useMemo(() => new Set(schemaFields.map((f) => f.key)), [schemaFields]);
  const missingRequiredCount = useMemo(() => getMissingRequiredSchemaFields(doc, schemaFields).length, [doc, schemaFields]);
  const allRows = useMemo(() => buildPropertyGridRows(doc, schemaFields, schemaPropKeys), [doc, schemaFields, schemaPropKeys]);
  const missingRequiredRows = useMemo(
    () => allRows.filter((row) => row.kind === "schema" && row.missingRequired),
    [allRows],
  );
  const populatedRows = useMemo(
    () => allRows.filter((row) => row.kind === "custom" || !isSchemaFieldValueMissing(row.field, doc.properties)),
    [allRows, doc.properties],
  );
  const isComposerExpanded = !isReadOnly && addComposerOpen;
  const directRows = isComposerExpanded ? allRows : !isReadOnly ? missingRequiredRows : [];
  const collapsedRows = isComposerExpanded ? [] : populatedRows;
  const showInlineOverflowToggle = isReadOnly && collapsedRows.length > 0;
  const hasVisibleChrome =
    directRows.length > 0 ||
    showInlineOverflowToggle ||
    isComposerExpanded ||
    (expanded && collapsedRows.length > 0);
  const availablePresets = useMemo(
    () => getPropertyPresets(doc.kind).filter((p) => !(doc.properties && p.key in doc.properties) && !schemaPropKeys.has(p.key)),
    [doc.kind, doc.properties, schemaPropKeys],
  );

  if (!hasVisibleChrome) {
    if (!schemaLoading) return null;
    return (
      <div
        aria-busy="true"
        aria-label={t("document.metaSchemaToggle")}
        className="flex flex-col gap-0.5 pt-1"
        data-schema-loading="true"
        data-testid="doc-hero-properties-loading"
      >
        <div className="grid grid-cols-[minmax(6rem,8.5rem)_minmax(0,1fr)] items-center gap-x-3 py-0.5 text-xs">
          <Skeleton className="h-4 w-16 rounded-sm" />
          <Skeleton className="h-5 w-28 rounded-md" />
        </div>
      </div>
    );
  }

  const updateSingleProperty = (key: string, nextValue: unknown): void => {
    const next: Record<string, unknown> = { ...(doc.properties ?? {}) };
    if (nextValue === undefined || nextValue === null || nextValue === "") delete next[key];
    else next[key] = nextValue;
    onUpdateProps(Object.keys(next).length > 0 ? next : null);
  };

  return (
    <div
      aria-busy={schemaLoading ? "true" : undefined}
      aria-label={missingRequiredCount > 0 ? t("inspector.requiredMissingBanner", { count: missingRequiredCount }) : t("document.metaSchemaToggle")}
      className={cn("flex flex-col", hasVisibleChrome && "gap-0.5 pt-1")}
      data-schema-loading={schemaLoading ? "true" : undefined}
      data-testid="doc-hero-properties-grid"
    >
      {directRows.map((row) => (
        <PropertyGridRowView doc={doc} editingKey={editingKey} editingVal={editingVal} isReadOnly={isReadOnly} key={`${row.kind}:${row.key}`} onOpenDocument={onOpenDocument} onUpdateProps={onUpdateProps} onUpdateSingleProperty={updateSingleProperty} row={row} setEditingKey={setEditingKey} setEditingVal={setEditingVal} workspaceDocs={workspaceDocs} />
      ))}
      {collapsedRows.length > 0 ? (
        <>
          <GridDisclosure duration="quick" open={expanded}>
            <div className="flex flex-col gap-0.5">
              {collapsedRows.map((row) => (
                <PropertyGridRowView doc={doc} editingKey={editingKey} editingVal={editingVal} isReadOnly={isReadOnly} key={`${row.kind}:${row.key}`} onOpenDocument={onOpenDocument} onUpdateProps={onUpdateProps} onUpdateSingleProperty={updateSingleProperty} row={row} setEditingKey={setEditingKey} setEditingVal={setEditingVal} workspaceDocs={workspaceDocs} />
              ))}
            </div>
          </GridDisclosure>
          {showInlineOverflowToggle ? (
            <div className="flex items-center pt-0.5">
              <button aria-expanded={expanded} className="inline-flex cursor-pointer items-center gap-1 rounded px-1 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-accent/55 hover:text-foreground" data-testid="doc-props-overflow-toggle" onClick={() => setExpanded((prev) => !prev)} type="button">
                {expanded ? <ChevronDownIcon className="size-3" /> : <ChevronRightIcon className="size-3" />}
                <span>{expanded ? t("document.collapseProps") : t("document.metaSchemaBadgeCount", { count: collapsedRows.length })}</span>
              </button>
            </div>
          ) : null}
        </>
      ) : null}
      {!isReadOnly && addComposerOpen ? (
        <DocumentPropertyAddForm
          availablePresets={availablePresets}
          onCancel={() => onAddComposerOpenChange(false)}
          onSelectPreset={(key, suggested) => {
            onUpdateProps({ ...(doc.properties ?? {}), [key]: suggested });
            setExpanded(true);
            setEditingKey(key);
            setEditingVal(suggested);
            onAddComposerOpenChange(false);
          }}
          onSubmitNewProp={(k, val) => {
            onUpdateProps({ ...(doc.properties ?? {}), [k]: val });
            setExpanded(true);
            onAddComposerOpenChange(false);
          }}
        />
      ) : null}
    </div>
  );
}
