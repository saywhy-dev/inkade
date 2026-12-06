import {
  formatPropertyScalar,
  type DocumentId,
  type DocumentSummary,
  type PropertyFieldDefinition,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Checkbox,
  cn,
  DatePicker,
  Input,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  PropertyOptionPill,
  Switch,
  TagList,
} from "@inkade/ui";
import { AddIcon } from "@solar-icons/react/linear/add";
import { CloseIcon } from "@solar-icons/react/linear/close";
import { SquareTopDownIcon } from "@solar-icons/react/linear/square-top-down";
import type React from "react";
import { useMemo, useState } from "react";

function formatSchemaCellValue(field: PropertyFieldDefinition, raw: unknown): string {
  if (raw === undefined || raw === null || raw === "") return "";
  if (field.type === "number" && typeof raw === "number") {
    if (field.numberFormat === "percent") return `${raw}%`;
    return field.numberUnit ? `${raw} ${field.numberUnit}` : String(raw);
  }
  return formatPropertyScalar(raw);
}

function SchemaSelectCell({
  field,
  raw,
  readOnly,
  onSaveValue,
}: {
  readonly field: PropertyFieldDefinition;
  readonly raw: unknown;
  readonly readOnly: boolean;
  readonly onSaveValue: (next: unknown) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const strVal = typeof raw === "string" ? raw : "";
  const activeOpt = field.options.find((o) => o.value === strVal);
  return (
    <div onClick={(e) => e.stopPropagation()}>
      <Menu>
        <MenuTrigger
          render={
            <button
              className="cursor-pointer rounded px-1 py-0.5 transition-colors hover:bg-muted disabled:cursor-default"
              disabled={readOnly}
              type="button"
            />
          }
        >
          {activeOpt ? (
            <PropertyOptionPill color={activeOpt.color} label={activeOpt.label} />
          ) : strVal ? (
            <PropertyOptionPill label={strVal} />
          ) : (
            <span className="text-xs text-muted-foreground">—</span>
          )}
        </MenuTrigger>
        <MenuPopup align="start">
          <MenuItem onClick={() => onSaveValue(undefined)}>
            <span className="text-muted-foreground">{t("schema.selectOptionPlaceholder")}</span>
          </MenuItem>
          {field.options.map((opt) => (
            <MenuItem key={opt.value} onClick={() => onSaveValue(opt.value)}>
              <PropertyOptionPill color={opt.color} label={opt.label} />
            </MenuItem>
          ))}
        </MenuPopup>
      </Menu>
    </div>
  );
}

function SchemaMultiSelectCell({
  field,
  raw,
  readOnly,
  onSaveValue,
}: {
  readonly field: PropertyFieldDefinition;
  readonly raw: unknown;
  readonly readOnly: boolean;
  readonly onSaveValue: (next: unknown) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const vals = Array.isArray(raw) ? raw.map(formatPropertyScalar).filter(Boolean) : [];
  const selectedSet = new Set(vals);

  const toggleOption = (optionValue: string): void => {
    const next = selectedSet.has(optionValue)
      ? vals.filter((v) => v !== optionValue)
      : [...vals, optionValue];
    onSaveValue(next.length > 0 ? next : undefined);
  };

  return (
    <div onClick={(e) => e.stopPropagation()}>
      <Popover>
        <PopoverTrigger
          render={
            <button
              aria-label={field.label}
              className="flex min-w-10 cursor-pointer flex-wrap items-center gap-1 rounded px-1 py-0.5 text-left transition-colors hover:bg-muted disabled:cursor-default"
              disabled={readOnly}
              type="button"
            />
          }
        >
          {vals.length === 0 ? (
            <span className="text-xs text-muted-foreground">—</span>
          ) : (
            vals.slice(0, 3).map((v) => {
              const opt = field.options.find((o) => o.value === v);
              return <PropertyOptionPill color={opt?.color} key={v} label={opt?.label ?? v} />;
            })
          )}
        </PopoverTrigger>
        <PopoverPopup align="start" className="w-52" viewportClassName="gap-1.5 p-2">
          <div className="flex items-center justify-between gap-2 px-1 pb-1 text-[11px] font-medium text-muted-foreground">
            <span className="truncate">{field.label}</span>
            {vals.length > 0 && (
              <button
                className="cursor-pointer text-[11px] text-muted-foreground hover:text-foreground"
                onClick={() => onSaveValue(undefined)}
                type="button"
              >
                {t("common.clear")}
              </button>
            )}
          </div>
          {field.options.length === 0 ? (
            <span className="px-1 py-1 text-xs text-muted-foreground">
              {t("schema.selectOptionPlaceholder")}
            </span>
          ) : (
            <div className="flex max-h-56 flex-col gap-0.5 overflow-y-auto">
              {field.options.map((opt) => {
                const checked = selectedSet.has(opt.value);
                return (
                  <label
                    className="flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-xs hover:bg-muted/70"
                    key={opt.value}
                  >
                    <Checkbox
                      checked={checked}
                      onCheckedChange={() => toggleOption(opt.value)}
                    />
                    <PropertyOptionPill color={opt.color} label={opt.label} />
                  </label>
                );
              })}
            </div>
          )}
        </PopoverPopup>
      </Popover>
    </div>
  );
}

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
  const { t } = useInkadeTranslation();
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
      <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
        <a
          className="inline-flex max-w-36 items-center gap-1 truncate text-xs text-primary hover:underline"
          href={raw}
          rel="noreferrer noopener"
          target="_blank"
        >
          <span className="truncate">{raw}</span>
          <SquareTopDownIcon className="size-3 shrink-0" />
        </a>
        {!readOnly && (
          <button
            aria-label={t("common.edit")}
            className="cursor-pointer rounded p-0.5 text-muted-foreground hover:bg-muted"
            onClick={() => {
              setDraft(raw);
              setEditing(true);
            }}
            type="button"
          >
            <AddIcon className="size-2.5" />
          </button>
        )}
      </div>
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

  const displayStr = formatSchemaCellValue(field, raw);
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

export interface InlineTagEditorCellProps {
  readonly doc: DocumentSummary;
  readonly allWorkspaceTags: readonly string[];
  readonly isReadOnly: boolean;
  readonly isPending: boolean;
  readonly onUpdateTags: (docId: DocumentId, tags: readonly string[]) => void;
}

/** Isolates tag popover open/draft state per cell so typing never triggers table-level column rebuilds. */
export function InlineTagEditorCell({
  doc,
  allWorkspaceTags,
  isReadOnly,
  isPending,
  onUpdateTags,
}: InlineTagEditorCellProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const tagSuggestions = useMemo(
    () => allWorkspaceTags.filter((tag) => !doc.tags.includes(tag)),
    [allWorkspaceTags, doc.tags],
  );

  return (
    <div onClick={(e) => e.stopPropagation()}>
      <Popover
        onOpenChange={(nextOpen) => {
          setOpen(nextOpen);
          if (!nextOpen) setDraft("");
        }}
        open={open}
      >
        <PopoverTrigger
          render={
            <button
              aria-label={t("library.quickEditTagsAria")}
              className="group/tagbtn flex w-full min-w-0 cursor-pointer items-center gap-1.5 rounded px-1 py-0.5 text-left transition-colors hover:bg-muted disabled:cursor-default"
              data-testid={`library-inline-tags-${doc.id}`}
              disabled={isReadOnly}
              type="button"
            />
          }
        >
          <div className="min-w-0 flex-1">
            <TagList
              emptyFallback={<span className="text-muted-foreground">—</span>}
              formatOverflow={(count) => t("library.moreTagsCount", { count })}
              maxFallbackVisible={2}
              size="sm"
              tags={doc.tags}
            />
          </div>
          {!isReadOnly && (
            <AddIcon className="size-3 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/tagbtn:opacity-100" />
          )}
        </PopoverTrigger>
        <PopoverPopup align="start" className="w-64" viewportClassName="p-2.5">
          <div className="flex flex-col gap-2.5">
            <form
              className="flex items-center gap-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                const cleanTag = draft.trim().replace(/^#+/, "");
                if (!cleanTag) return;
                if (!doc.tags.includes(cleanTag)) {
                  onUpdateTags(doc.id, [...doc.tags, cleanTag]);
                }
                setDraft("");
              }}
            >
              <Input
                className="min-w-0 flex-1 text-xs"
                onChange={(e) => setDraft(e.target.value)}
                placeholder={t("library.addTagPlaceholder")}
                size="sm"
                type="text"
                value={draft}
              />
              <Button disabled={!draft.trim() || isPending} size="xs" type="submit">
                {t("library.addTagAction")}
              </Button>
            </form>
            {doc.tags.length > 0 && (
              <div className="flex flex-wrap gap-1 border-t border-border/60 pt-2">
                {doc.tags.map((tag) => (
                  <button
                    className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-accent px-2 py-0.5 text-[11px] font-medium text-foreground transition-colors hover:bg-destructive/15 hover:text-destructive"
                    key={tag}
                    onClick={() =>
                      onUpdateTags(
                        doc.id,
                        doc.tags.filter((item) => item !== tag),
                      )
                    }
                    type="button"
                  >
                    <span>{tag}</span>
                    <CloseIcon className="size-2.5" />
                  </button>
                ))}
              </div>
            )}
            {tagSuggestions.length === 0 ? (
              doc.tags.length === 0 && (
                <p className="text-[11px] text-muted-foreground">{t("library.noWorkspaceTags")}</p>
              )
            ) : (
              <div className="flex max-h-32 flex-wrap gap-1 overflow-y-auto border-t border-border/60 pt-2">
                {tagSuggestions.map((tag) => (
                  <button
                    className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-border/70 px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:border-foreground/30 hover:bg-muted hover:text-foreground"
                    key={tag}
                    onClick={() => onUpdateTags(doc.id, [...doc.tags, tag])}
                    type="button"
                  >
                    <AddIcon className="size-2.5" />
                    <span>{tag}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </PopoverPopup>
      </Popover>
    </div>
  );
}
