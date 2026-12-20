import {
  formatPropertyScalar,
  PROPERTY_FIELD_TYPES,
  type DocumentId,
  type DocumentSummary,
  type PropertyFieldDefinition,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { DocumentKindIcon, PropertyOptionPill } from "@inkade/ui";
import type React from "react";

export interface SchemaFieldReadonlyValueProps {
  readonly field: PropertyFieldDefinition;
  readonly value: unknown;
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly onOpenDocument?: ((docId: DocumentId) => void) | undefined;
}

export function SchemaFieldReadonlyValue({
  field,
  value,
  workspaceDocs,
  onOpenDocument,
}: SchemaFieldReadonlyValueProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  if (field.type === PROPERTY_FIELD_TYPES.byKey.Select) {
    const strVal = typeof value === "string" ? value : "";
    const activeOpt = field.options.find((o) => o.value === strVal);
    return activeOpt ? (
      <PropertyOptionPill color={activeOpt.color} label={activeOpt.label} />
    ) : (
      <span className="truncate text-xs text-muted-foreground">{strVal || t("common.none")}</span>
    );
  }

  if (field.type === PROPERTY_FIELD_TYPES.byKey.MultiSelect) {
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

  if (field.type === PROPERTY_FIELD_TYPES.byKey.Checkbox) {
    return (
      <span className="text-xs text-foreground">
        {Boolean(value) ? t("schema.checkboxEnabled") : t("schema.checkboxDisabled")}
      </span>
    );
  }

  if (field.type === PROPERTY_FIELD_TYPES.byKey.RelationDoc) {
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
