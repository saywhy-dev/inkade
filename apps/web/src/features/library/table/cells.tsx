import {
  formatPropertyScalar,
  PROPERTY_FIELD_TYPES,
  type DocumentSummary,
  type PropertyFieldDefinition,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, cn, DatePicker, Input, Switch } from "@inkade/ui";
import { ExternalLinkIcon, PencilIcon } from "@inkade/ui/icons";
import type React from "react";
import { useRef, useState } from "react";
import { SchemaMultiSelectCell, SchemaSelectCell } from "./choice-cells.tsx";
import { formatSchemaPropertyCellValue } from "./property-field-strategies.ts";
import { isImeReactKeyEvent } from "../../../lib/shortcuts.ts";

function SchemaInlineTextInput({
  field,
  initialValue,
  draft,
  onDraftChange,
  onCommit,
  onCancel,
}: {
  readonly field: PropertyFieldDefinition;
  readonly initialValue: string;
  readonly draft: string;
  readonly onDraftChange: (next: string) => void;
  readonly onCommit: (nextValue: unknown) => void;
  readonly onCancel: () => void;
}): React.ReactElement {
  const cancelledRef = useRef(false);
  return (
    <div onClick={(e) => e.stopPropagation()}>
      <Input
        aria-label={field.label}
        autoFocus
        className="h-6 w-28 text-xs"
        onBlur={() => {
          if (cancelledRef.current) {
            cancelledRef.current = false;
            return;
          }
          onCancel();
          const trimmed = draft.trim();
          const initialTrimmed = initialValue.trim();
          if (trimmed === initialTrimmed) return;
          if (!trimmed) {
            onCommit(undefined);
            return;
          }
          if (field.type === PROPERTY_FIELD_TYPES.byKey.Number) {
            const num = Number(trimmed);
            if (!Number.isFinite(num)) return;
            if (initialTrimmed !== "" && Number(initialTrimmed) === num) return;
            onCommit(num);
            return;
          }
          onCommit(trimmed);
        }}
        onChange={(e) => onDraftChange(e.target.value)}
        onKeyDown={(e) => {
          if (isImeReactKeyEvent(e)) return;
          if (e.key === "Enter") {
            e.preventDefault();
            e.currentTarget.blur();
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            e.nativeEvent.stopPropagation();
            cancelledRef.current = true;
            onCancel();
          }
        }}
        size="sm"
        type={field.type === PROPERTY_FIELD_TYPES.byKey.Number ? "number" : "text"}
        value={draft}
      />
    </div>
  );
}

function SchemaUrlDisplay({
  href,
  readOnly,
  onStartEdit,
}: {
  readonly href: string;
  readonly readOnly: boolean;
  readonly onStartEdit: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
      <a
        className="inline-flex max-w-36 items-center gap-1 truncate text-xs text-primary hover:underline"
        href={href}
        rel="noreferrer noopener"
        target="_blank"
      >
        <span className="truncate">{href}</span>
        <ExternalLinkIcon className="size-3 shrink-0" />
      </a>
      {!readOnly && (
        <Button
          aria-label={t("common.edit")}
          className="size-5 text-muted-foreground"
          onClick={onStartEdit}
          size="icon-xs"
          type="button"
          variant="ghost"
        >
          <PencilIcon />
        </Button>
      )}
    </div>
  );
}

export function SchemaInlineCellEditor({
  doc,
  field,
  readOnly,
  onSaveValue,
}: {
  readonly doc: DocumentSummary;
  readonly field: PropertyFieldDefinition;
  readonly readOnly: boolean;
  readonly onSaveValue: (next: unknown) => void;
}): React.ReactElement {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const raw = doc.properties?.[field.key];

  if (field.type === PROPERTY_FIELD_TYPES.byKey.Checkbox) {
    const isUnset = raw === undefined || raw === null;
    return (
      <div
        className={cn(
          "inline-flex items-center gap-1.5 transition-opacity",
          isUnset && "opacity-55 hover:opacity-100 focus-within:opacity-100",
        )}
        onClick={(e) => e.stopPropagation()}
      >
        <Switch
          aria-label={field.label}
          checked={Boolean(raw)}
          disabled={readOnly}
          onCheckedChange={(next) => onSaveValue(next)}
        />
      </div>
    );
  }
  if (field.type === PROPERTY_FIELD_TYPES.byKey.Select) {
    return (
      <SchemaSelectCell field={field} onSaveValue={onSaveValue} raw={raw} readOnly={readOnly} />
    );
  }
  if (field.type === PROPERTY_FIELD_TYPES.byKey.MultiSelect) {
    return (
      <SchemaMultiSelectCell
        field={field}
        onSaveValue={onSaveValue}
        raw={raw}
        readOnly={readOnly}
      />
    );
  }
  if (field.type === PROPERTY_FIELD_TYPES.byKey.Date) {
    const dateValue = typeof raw === "string" ? raw : "";
    return (
      <div className="inline-flex items-center" onClick={(e) => e.stopPropagation()}>
        <DatePicker
          ariaLabel={field.label}
          className="h-6 min-w-24 border-transparent bg-transparent px-1.5 text-xs shadow-none hover:border-border/70 hover:bg-muted/60"
          disabled={readOnly}
          onChange={(next) => onSaveValue(next || undefined)}
          placeholder="—"
          size="xs"
          testId={`schema-inline-date-${field.key}`}
          value={dateValue}
        />
      </div>
    );
  }
  if (field.type === PROPERTY_FIELD_TYPES.byKey.Url && typeof raw === "string" && raw.trim() && !editing) {
    return (
      <SchemaUrlDisplay
        href={raw}
        onStartEdit={() => {
          setDraft(raw);
          setEditing(true);
        }}
        readOnly={readOnly}
      />
    );
  }
  if (editing && !readOnly) {
    return (
      <SchemaInlineTextInput
        draft={draft}
        field={field}
        initialValue={formatPropertyScalar(raw)}
        onCancel={() => setEditing(false)}
        onCommit={onSaveValue}
        onDraftChange={setDraft}
      />
    );
  }

  const displayStr = formatSchemaPropertyCellValue(field, raw);
  return (
    <button
      className="min-w-10 cursor-text truncate rounded px-1 py-0.5 text-left text-xs text-foreground transition-colors hover:bg-muted/70 disabled:cursor-default"
      disabled={readOnly}
      onClick={(e) => {
        if (readOnly) return;
        e.stopPropagation();
        setDraft(formatPropertyScalar(raw));
        setEditing(true);
      }}
      type="button"
    >
      {displayStr || <span className="text-muted-foreground">—</span>}
    </button>
  );
}
