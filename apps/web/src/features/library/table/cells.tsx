import {
  formatPropertyScalar,
  type DocumentSummary,
  type PropertyFieldDefinition,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { cn, DatePicker, Input, Switch } from "@inkade/ui";
import { AddIcon } from "@solar-icons/react/linear/add";
import { SquareTopDownIcon } from "@solar-icons/react/linear/square-top-down";
import type React from "react";
import { useState } from "react";
import { SchemaMultiSelectCell, SchemaSelectCell } from "./choice-cells.tsx";
import { formatSchemaPropertyCellValue } from "./property-field-strategies.ts";

function SchemaInlineTextInput({
  field,
  draft,
  onDraftChange,
  onCommit,
  onCancel,
}: {
  readonly field: PropertyFieldDefinition;
  readonly draft: string;
  readonly onDraftChange: (next: string) => void;
  readonly onCommit: (nextValue: unknown) => void;
  readonly onCancel: () => void;
}): React.ReactElement {
  return (
    <div onClick={(e) => e.stopPropagation()}>
      <Input
        autoFocus
        className="h-6 w-28 text-xs"
        onBlur={() => {
          onCancel();
          const trimmed = draft.trim();
          if (!trimmed) {
            onCommit(undefined);
            return;
          }
          if (field.type === "number") {
            const num = Number(trimmed);
            if (Number.isFinite(num)) onCommit(num);
            return;
          }
          onCommit(trimmed);
        }}
        onChange={(e) => onDraftChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Enter") {
            e.preventDefault();
            e.currentTarget.blur();
          } else if (e.key === "Escape") {
            onCancel();
          }
        }}
        size="sm"
        type={field.type === "number" ? "number" : "text"}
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
        <SquareTopDownIcon className="size-3 shrink-0" />
      </a>
      {!readOnly && (
        <button
          aria-label={t("common.edit")}
          className="cursor-pointer rounded p-0.5 text-muted-foreground hover:bg-muted"
          onClick={onStartEdit}
          type="button"
        >
          <AddIcon className="size-2.5" />
        </button>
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

  if (field.type === "checkbox") {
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
  if (field.type === "select") {
    return (
      <SchemaSelectCell field={field} onSaveValue={onSaveValue} raw={raw} readOnly={readOnly} />
    );
  }
  if (field.type === "multi_select") {
    return (
      <SchemaMultiSelectCell
        field={field}
        onSaveValue={onSaveValue}
        raw={raw}
        readOnly={readOnly}
      />
    );
  }
  if (field.type === "date") {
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
  if (field.type === "url" && typeof raw === "string" && raw.trim() && !editing) {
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
