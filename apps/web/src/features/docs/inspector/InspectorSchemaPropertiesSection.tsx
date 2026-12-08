import {
  INTERNAL_HIDDEN_PROPERTY_KEYS,
  type DocumentId,
  type DocumentRecord,
  type DocumentSummary,
  type PropertyFieldDefinition,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, Input } from "@inkade/ui";
import { CloseIcon, PlusIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useState } from "react";
import { getPropertyPresets } from "../../shell/typed-properties.ts";
import { isSchemaFieldValueMissing } from "./helpers.ts";
import { SchemaTypedFieldControl } from "./SchemaTypedFieldControl.tsx";

export interface InspectorSchemaPropertiesSectionProps {
  readonly doc: DocumentRecord;
  readonly schemaFields: readonly PropertyFieldDefinition[];
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly isReadOnly: boolean;
  readonly onUpdateProps: (next: Record<string, unknown> | null) => void;
  readonly onOpenDocument?: ((docId: DocumentId) => void) | undefined;
}

function SchemaTypedFieldsList({
  doc,
  schemaFields,
  workspaceDocs,
  isReadOnly,
  onUpdateSingleProperty,
  onOpenDocument,
}: {
  readonly doc: DocumentRecord;
  readonly schemaFields: readonly PropertyFieldDefinition[];
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly isReadOnly: boolean;
  readonly onUpdateSingleProperty: (key: string, nextValue: unknown) => void;
  readonly onOpenDocument?: ((docId: DocumentId) => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="mt-1 flex flex-col gap-1.5 border-t border-border/50 pt-2">
      {schemaFields.map((field) => {
        const isMissingRequired = field.requiredByAgent && isSchemaFieldValueMissing(field, doc.properties);
        return (
          <div className="flex items-center justify-between gap-2 text-xs" data-testid={`schema-prop-${field.key}`} key={field.key}>
            <div className="flex w-24 shrink-0 flex-col gap-0.5">
              <span className="truncate text-muted-foreground" title={field.label}>{field.label}</span>
              {isMissingRequired && (
                <Badge className="w-fit" size="sm" variant="warning">{t("schema.requiredBadge")}</Badge>
              )}
            </div>
            <div className="flex min-w-0 flex-1 items-center justify-end">
              <SchemaTypedFieldControl
                field={field}
                onChangeValue={(next) => onUpdateSingleProperty(field.key, next)}
                onOpenDocument={onOpenDocument}
                readOnly={isReadOnly}
                value={doc.properties?.[field.key]}
                workspaceDocs={workspaceDocs}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}

function CustomPropertiesList({
  customProps,
  docProperties,
  isReadOnly,
  editingPropKey,
  editingPropVal,
  setEditingPropKey,
  setEditingPropVal,
  onUpdateProps,
}: {
  readonly customProps: readonly [string, unknown][];
  readonly docProperties: Record<string, unknown> | null | undefined;
  readonly isReadOnly: boolean;
  readonly editingPropKey: string | null;
  readonly editingPropVal: string;
  readonly setEditingPropKey: (key: string | null) => void;
  readonly setEditingPropVal: (val: string) => void;
  readonly onUpdateProps: (next: Record<string, unknown> | null) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="mt-1 flex flex-col gap-1 border-t border-border/50 pt-2">
      {customProps.map(([k, v]) => {
        const displayVal = typeof v === "string" ? v : JSON.stringify(v);
        const isEditingThis = editingPropKey === k;
        return (
          <div className="flex items-center justify-between gap-2 text-xs" key={k}>
            <span className="w-24 shrink-0 truncate font-mono text-muted-foreground" title={k}>{k}</span>
            <div className="flex min-w-0 flex-1 items-center justify-end gap-1">
              {!isReadOnly && isEditingThis ? (
                <Input
                  autoFocus
                  className="min-w-0 flex-1 text-right text-xs font-medium"
                  onBlur={() => {
                    const nextVal = editingPropVal.trim();
                    if (nextVal !== displayVal) onUpdateProps({ ...(docProperties ?? {}), [k]: nextVal });
                    setEditingPropKey(null);
                  }}
                  onChange={(e) => setEditingPropVal(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return;
                    if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); }
                    else if (e.key === "Escape") { e.preventDefault(); setEditingPropKey(null); }
                  }}
                  placeholder={t("document.propertyValueEmptyPlaceholder")}
                  size="sm"
                  type="text"
                  value={editingPropVal}
                />
              ) : (
                <button
                  className="min-w-0 flex-1 cursor-text truncate rounded px-1 py-0.5 text-right font-medium text-foreground transition-colors hover:bg-accent/60"
                  disabled={isReadOnly}
                  onClick={() => {
                    if (isReadOnly) return;
                    setEditingPropKey(k);
                    setEditingPropVal(displayVal);
                  }}
                  type="button"
                >
                  {displayVal || (
                    <span className="font-normal text-muted-foreground/60">{t("document.propertyValueEmptyPlaceholder")}</span>
                  )}
                </button>
              )}
              {!isReadOnly && (
                <button
                  aria-label={t("document.removePropertyAria", { key: k })}
                  className="cursor-pointer text-muted-foreground hover:text-destructive-text"
                  onClick={() => {
                    const next = { ...(docProperties ?? {}) };
                    delete next[k];
                    onUpdateProps(Object.keys(next).length > 0 ? next : null);
                  }}
                  type="button"
                >
                  <CloseIcon className="size-3" />
                </button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function AddCustomPropertyForm({
  newPropKey,
  newPropValue,
  newPropKeyError,
  onChangeKey,
  onChangeValue,
  onCancel,
  onSubmit,
}: {
  readonly newPropKey: string;
  readonly newPropValue: string;
  readonly newPropKeyError: string | null;
  readonly onChangeKey: (val: string) => void;
  readonly onChangeValue: (val: string) => void;
  readonly onCancel: () => void;
  readonly onSubmit: (e: React.FormEvent<HTMLFormElement>) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <form className="flex flex-col gap-1.5 rounded-md border border-border/60 bg-background/60 p-2" noValidate onSubmit={onSubmit}>
      <div className="flex items-start gap-1.5">
        <div className="flex w-24 flex-col gap-1">
          <Input
            aria-invalid={newPropKeyError ? true : undefined}
            className="h-7 w-full text-xs"
            onChange={(e) => onChangeKey(e.target.value)}
            placeholder={t("document.propertyKeyPlaceholder")}
            size="sm"
            value={newPropKey}
          />
          {newPropKeyError ? <p className="text-[11px] text-destructive-text">{newPropKeyError}</p> : null}
        </div>
        <div className="min-w-0 flex-1">
          <Input
            className="h-7 w-full text-xs"
            onChange={(e) => onChangeValue(e.target.value)}
            placeholder={t("document.propertyValuePlaceholder")}
            size="sm"
            value={newPropValue}
          />
        </div>
      </div>
      <div className="flex justify-end gap-1">
        <Button onClick={onCancel} size="xs" type="button" variant="ghost">{t("common.cancel")}</Button>
        <Button size="xs" type="submit" variant="secondary">{t("common.add")}</Button>
      </div>
    </form>
  );
}

export function InspectorSchemaPropertiesSection({
  doc,
  schemaFields,
  workspaceDocs,
  isReadOnly,
  onUpdateProps,
  onOpenDocument,
}: InspectorSchemaPropertiesSectionProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [editingPropKey, setEditingPropKey] = useState<string | null>(null);
  const [editingPropVal, setEditingPropVal] = useState("");
  const [addPropOpen, setAddPropOpen] = useState(false);
  const [newPropKey, setNewPropKey] = useState("");
  const [newPropValue, setNewPropValue] = useState("");
  const [newPropKeyError, setNewPropKeyError] = useState<string | null>(null);

  const schemaPropKeys = useMemo(() => new Set(schemaFields.map((f) => f.key)), [schemaFields]);
  const customProps = useMemo(
    () => Object.entries(doc.properties ?? {}).filter(([key]) => !INTERNAL_HIDDEN_PROPERTY_KEYS.has(key) && !schemaPropKeys.has(key)),
    [doc.properties, schemaPropKeys],
  );
  const availablePresets = useMemo(
    () => getPropertyPresets(doc.kind).filter((preset) => !(doc.properties && preset.key in doc.properties) && !schemaPropKeys.has(preset.key)),
    [doc.kind, doc.properties, schemaPropKeys],
  );

  const updateSingleProperty = (key: string, nextValue: unknown): void => {
    const next: Record<string, unknown> = { ...(doc.properties ?? {}) };
    if (nextValue === undefined || nextValue === null || nextValue === "") delete next[key];
    else next[key] = nextValue;
    onUpdateProps(Object.keys(next).length > 0 ? next : null);
  };

  const handleSubmitNewProp = (e: React.FormEvent<HTMLFormElement>): void => {
    e.preventDefault();
    const k = newPropKey.trim();
    if (!k) { setNewPropKeyError(t("validation.required")); return; }
    onUpdateProps({ ...(doc.properties ?? {}), [k]: newPropValue.trim() });
    setNewPropKey("");
    setNewPropValue("");
    setNewPropKeyError(null);
    setAddPropOpen(false);
  };

  return (
    <>
      {schemaFields.length > 0 && (
        <SchemaTypedFieldsList
          doc={doc}
          isReadOnly={isReadOnly}
          onOpenDocument={onOpenDocument}
          onUpdateSingleProperty={updateSingleProperty}
          schemaFields={schemaFields}
          workspaceDocs={workspaceDocs}
        />
      )}
      {customProps.length > 0 && (
        <CustomPropertiesList
          customProps={customProps}
          docProperties={doc.properties}
          editingPropKey={editingPropKey}
          editingPropVal={editingPropVal}
          isReadOnly={isReadOnly}
          onUpdateProps={onUpdateProps}
          setEditingPropKey={setEditingPropKey}
          setEditingPropVal={setEditingPropVal}
        />
      )}
      {!isReadOnly && (availablePresets.length > 0 || !addPropOpen) && (
        <div className="flex flex-wrap items-center gap-1 pt-0.5">
          <Button onClick={() => setAddPropOpen((prev) => !prev)} size="xs" type="button" variant="ghost">
            <PlusIcon className="size-3" />
            {t("document.addProperty")}
          </Button>
          {availablePresets.map((preset) => (
            <Button
              key={preset.key}
              onClick={() => {
                const suggested = preset.suggestedValues?.[0] ?? "";
                onUpdateProps({ ...(doc.properties ?? {}), [preset.key]: suggested });
                setEditingPropKey(preset.key);
                setEditingPropVal(suggested);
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
      )}
      {!isReadOnly && addPropOpen && (
        <AddCustomPropertyForm
          newPropKey={newPropKey}
          newPropKeyError={newPropKeyError}
          newPropValue={newPropValue}
          onCancel={() => { setNewPropKeyError(null); setAddPropOpen(false); }}
          onChangeKey={(val) => { setNewPropKey(val); if (newPropKeyError) setNewPropKeyError(null); }}
          onChangeValue={setNewPropValue}
          onSubmit={handleSubmitNewProp}
        />
      )}
    </>
  );
}
