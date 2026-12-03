import {
  formatPropertyScalar,
  type DocumentId,
  type DocumentSummary,
  type PropertyFieldDefinition,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { PropertyOptionPill } from "@inkade/editor";
import {
  Button,
  DocumentKindIcon,
  Input,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  Switch,
} from "@inkade/ui";
import { LinkMinimalistic2Icon } from "@solar-icons/react/linear/link-minimalistic-2";
import { SquareTopDownIcon } from "@solar-icons/react/linear/square-top-down";
import type React from "react";
import { useState } from "react";

export interface SchemaTypedFieldControlProps {
  readonly field: PropertyFieldDefinition;
  readonly value: unknown;
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly readOnly?: boolean | undefined;
  readonly onChangeValue: (next: unknown) => void;
  readonly onOpenDocument?: ((docId: DocumentId) => void) | undefined;
}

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
  const [relationQuery, setRelationQuery] = useState("");
  const [relationOpen, setRelationOpen] = useState(false);

  if (readOnly) {
    if (field.type === "select") {
      const strVal = typeof value === "string" ? value : "";
      const activeOpt = field.options.find((o) => o.value === strVal);
      return activeOpt ? (
        <PropertyOptionPill color={activeOpt.color} label={activeOpt.label} />
      ) : (
        <span className="truncate text-xs text-muted-foreground">{strVal || t("common.none")}</span>
      );
    }
    if (field.type === "multi_select") {
      const selectedValues = Array.isArray(value) ? value.map(formatPropertyScalar) : [];
      if (selectedValues.length === 0) {
        return <span className="text-xs text-muted-foreground">{t("common.none")}</span>;
      }
      return (
        <div className="flex flex-wrap justify-end gap-1">
          {selectedValues.map((val) => {
            const opt = field.options.find((o) => o.value === val);
            return opt ? (
              <PropertyOptionPill color={opt.color} key={val} label={opt.label} />
            ) : (
              <span className="text-xs text-foreground" key={val}>
                {val}
              </span>
            );
          })}
        </div>
      );
    }
    if (field.type === "checkbox") {
      return (
        <span className="text-xs text-foreground">
          {Boolean(value) ? t("schema.checkboxEnabled") : t("schema.checkboxDisabled")}
        </span>
      );
    }
    if (field.type === "relation_doc") {
      const relatedId = typeof value === "string" ? value : null;
      const relatedDoc = relatedId ? workspaceDocs.find((d) => d.id === relatedId) : null;
      if (!relatedDoc) {
        return <span className="text-xs text-muted-foreground">{t("common.none")}</span>;
      }
      return (
        <button
          className="inline-flex max-w-44 cursor-pointer items-center gap-1 truncate rounded px-1.5 py-0.5 text-xs font-medium text-foreground hover:bg-accent"
          onClick={() => onOpenDocument?.(relatedDoc.id)}
          type="button"
        >
          <DocumentKindIcon kind={relatedDoc.kind} size="xs" />
          <span className="truncate">{relatedDoc.title}</span>
        </button>
      );
    }
    const scalar = formatPropertyScalar(value);
    return (
      <span className="truncate font-mono text-xs text-foreground">
        {scalar || t("common.none")}
      </span>
    );
  }

  if (field.type === "select") {
    const strVal = typeof value === "string" ? value : "__none__";
    const activeOpt = field.options.find((o) => o.value === strVal);
    return (
      <Select<string>
        onValueChange={(nextVal) =>
          onChangeValue(!nextVal || nextVal === "__none__" ? undefined : nextVal)
        }
        value={strVal}
      >
        <SelectTrigger className="h-7 min-w-0 flex-1 text-xs" size="sm">
          <SelectValue>
            {activeOpt ? (
              <PropertyOptionPill color={activeOpt.color} label={activeOpt.label} />
            ) : strVal !== "__none__" ? (
              strVal
            ) : (
              t("schema.selectOptionPlaceholder")
            )}
          </SelectValue>
        </SelectTrigger>
        <SelectPopup>
          <SelectItem value="__none__">{t("schema.selectOptionPlaceholder")}</SelectItem>
          {field.options.map((opt) => (
            <SelectItem key={opt.value} value={opt.value}>
              <PropertyOptionPill color={opt.color} label={opt.label} />
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    );
  }

  if (field.type === "multi_select") {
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
              const parts = e.target.value
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean);
              onChangeValue(parts.length > 0 ? parts : undefined);
            }}
            placeholder={t("schema.addTagOptionPlaceholder")}
            size="sm"
          />
        )}
      </div>
    );
  }

  if (field.type === "checkbox") {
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

  if (field.type === "date") {
    const dateVal = typeof value === "string" ? value.slice(0, 10) : "";
    return (
      <Input
        className="h-7 w-36 font-mono text-xs"
        onChange={(e) => onChangeValue(e.target.value ? e.target.value : undefined)}
        size="sm"
        type="date"
        value={dateVal}
      />
    );
  }

  if (field.type === "number") {
    const strNum =
      typeof value === "number" ? String(value) : typeof value === "string" ? value : "";
    return (
      <div className="flex items-center gap-1">
        <Input
          className="h-7 w-24 text-right font-mono text-xs tabular-nums"
          defaultValue={strNum}
          key={`${field.key}:${strNum}`}
          onBlur={(e) => {
            const raw = e.target.value.trim();
            if (!raw) {
              onChangeValue(undefined);
              return;
            }
            const parsed = Number(raw);
            if (Number.isFinite(parsed)) {
              onChangeValue(parsed);
            }
          }}
          size="sm"
          type="number"
        />
        {field.numberUnit && (
          <span className="text-[11px] text-muted-foreground">{field.numberUnit}</span>
        )}
      </div>
    );
  }

  if (field.type === "url") {
    const urlStr = typeof value === "string" ? value : "";
    return (
      <div className="flex min-w-0 flex-1 items-center gap-1">
        <Input
          className="h-7 min-w-0 flex-1 text-xs"
          defaultValue={urlStr}
          key={`${field.key}:${urlStr}`}
          onBlur={(e) => {
            const raw = e.target.value.trim();
            onChangeValue(raw || undefined);
          }}
          placeholder={t("schema.types.url")}
          size="sm"
          type="url"
        />
        {urlStr && (
          <a
            aria-label={t("schema.urlOpenLink")}
            className="inline-flex size-6 shrink-0 items-center justify-center rounded border border-border/70 text-primary hover:bg-accent"
            href={urlStr}
            rel="noreferrer noopener"
            target="_blank"
            title={t("schema.urlOpenLink")}
          >
            <SquareTopDownIcon className="size-3" />
          </a>
        )}
      </div>
    );
  }

  if (field.type === "relation_doc") {
    const relatedId = typeof value === "string" ? value : null;
    const relatedDoc = relatedId ? workspaceDocs.find((d) => d.id === relatedId) : null;
    const needle = relationQuery.trim().toLowerCase();
    const candidates = workspaceDocs
      .filter((d) => d.trashedAt === null && (!needle || d.title.toLowerCase().includes(needle)))
      .slice(0, 8);

    return (
      <div className="flex min-w-0 flex-1 items-center justify-end gap-1">
        {relatedDoc && onOpenDocument && (
          <button
            className="inline-flex max-w-36 cursor-pointer items-center gap-1 truncate rounded bg-muted/50 px-1.5 py-0.5 text-[11px] font-medium text-foreground hover:bg-accent"
            onClick={() => onOpenDocument(relatedDoc.id)}
            type="button"
          >
            <DocumentKindIcon kind={relatedDoc.kind} size="xs" />
            <span className="truncate">{relatedDoc.title}</span>
          </button>
        )}
        <Popover onOpenChange={setRelationOpen} open={relationOpen}>
          <PopoverTrigger
            render={
              <Button size="xs" type="button" variant="ghost">
                <LinkMinimalistic2Icon className="size-3" />
                <span>{relatedDoc ? t("common.edit") : t("schema.types.relation_doc")}</span>
              </Button>
            }
          />
          <PopoverPopup align="end" className="w-64" viewportClassName="p-2">
            <div className="flex flex-col gap-1.5">
              <Input
                onChange={(e) => setRelationQuery(e.target.value)}
                placeholder={t("schema.relationSearchPlaceholder")}
                size="sm"
                value={relationQuery}
              />
              <div className="flex max-h-44 flex-col gap-0.5 overflow-y-auto">
                {candidates.map((cand) => (
                  <button
                    className="flex cursor-pointer items-center gap-1.5 rounded px-2 py-1 text-left text-xs hover:bg-accent"
                    key={cand.id}
                    onClick={() => {
                      onChangeValue(cand.id);
                      setRelationOpen(false);
                    }}
                    type="button"
                  >
                    <DocumentKindIcon kind={cand.kind} size="xs" />
                    <span className="truncate">{cand.title}</span>
                  </button>
                ))}
              </div>
              {relatedId && (
                <Button
                  onClick={() => {
                    onChangeValue(undefined);
                    setRelationOpen(false);
                  }}
                  size="xs"
                  type="button"
                  variant="ghost"
                >
                  {t("schema.relationClear")}
                </Button>
              )}
            </div>
          </PopoverPopup>
        </Popover>
      </div>
    );
  }

  const textVal = formatPropertyScalar(value);
  return (
    <Input
      className="h-7 min-w-0 flex-1 text-xs"
      defaultValue={textVal}
      key={`${field.key}:${textVal}`}
      onBlur={(e) => {
        const raw = e.target.value.trim();
        onChangeValue(raw || undefined);
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter") {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }}
      size="sm"
    />
  );
}
