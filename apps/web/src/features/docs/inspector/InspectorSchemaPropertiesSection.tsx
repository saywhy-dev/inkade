import { zodResolver } from "@hookform/resolvers/zod";
import {
  INTERNAL_HIDDEN_PROPERTY_KEYS,
  type DocumentId,
  type DocumentRecord,
  type DocumentSummary,
  type PropertyFieldDefinition,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  Form,
  FormControl,
  FormField,
  FormItem,
  FormMessage,
  Input,
} from "@inkade/ui";
import { AddIcon } from "@solar-icons/react/linear/add";
import { CloseIcon } from "@solar-icons/react/linear/close";
import type React from "react";
import { useMemo, useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { getPropertyPresets } from "../../shell/typed-properties.ts";
import { SchemaTypedFieldControl } from "./SchemaTypedFieldControl.tsx";

export interface InspectorSchemaPropertiesSectionProps {
  readonly doc: DocumentRecord;
  readonly schemaFields: readonly PropertyFieldDefinition[];
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly isReadOnly: boolean;
  readonly onUpdateProps: (next: Record<string, unknown> | null) => void;
  readonly onOpenDocument?: ((docId: DocumentId) => void) | undefined;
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

  const propSchema = useMemo(
    () =>
      z.object({
        key: z.string().trim().min(1, t("validation.required")),
        value: z.string(),
      }),
    [t],
  );
  const addPropForm = useForm<{ key: string; value: string }>({
    resolver: zodResolver(propSchema),
    defaultValues: { key: "", value: "" },
  });

  const schemaPropKeys = useMemo(() => new Set(schemaFields.map((f) => f.key)), [schemaFields]);
  const customProps = useMemo(
    () =>
      Object.entries(doc.properties ?? {}).filter(
        ([key]) => !INTERNAL_HIDDEN_PROPERTY_KEYS.has(key) && !schemaPropKeys.has(key),
      ),
    [doc.properties, schemaPropKeys],
  );
  const availablePresets = useMemo(
    () =>
      getPropertyPresets(doc.kind).filter(
        (preset) =>
          !(doc.properties && preset.key in doc.properties) && !schemaPropKeys.has(preset.key),
      ),
    [doc.kind, doc.properties, schemaPropKeys],
  );

  const updateSingleProperty = (key: string, nextValue: unknown): void => {
    const next: Record<string, unknown> = { ...(doc.properties ?? {}) };
    if (nextValue === undefined || nextValue === null || nextValue === "") {
      delete next[key];
    } else {
      next[key] = nextValue;
    }
    onUpdateProps(Object.keys(next).length > 0 ? next : null);
  };

  return (
    <>
      {schemaFields.length > 0 && (
        <div className="mt-1 flex flex-col gap-1.5 border-t border-border/50 pt-2">
          {schemaFields.map((field) => {
            const currentVal = doc.properties?.[field.key];
            const isMissingRequired =
              field.requiredByAgent &&
              (currentVal === undefined ||
                currentVal === null ||
                currentVal === "" ||
                (Array.isArray(currentVal) && currentVal.length === 0));

            return (
              <div
                className="flex items-center justify-between gap-2 text-xs"
                data-testid={`schema-prop-${field.key}`}
                key={field.key}
              >
                <div className="flex w-24 shrink-0 flex-col gap-0.5">
                  <span className="truncate text-muted-foreground" title={field.label}>
                    {field.label}
                  </span>
                  {isMissingRequired && (
                    <Badge className="w-fit" size="sm" variant="warning">
                      {t("schema.requiredBadge")}
                    </Badge>
                  )}
                </div>
                <div className="flex min-w-0 flex-1 items-center justify-end">
                  <SchemaTypedFieldControl
                    field={field}
                    onChangeValue={(next) => updateSingleProperty(field.key, next)}
                    onOpenDocument={onOpenDocument}
                    readOnly={isReadOnly}
                    value={currentVal}
                    workspaceDocs={workspaceDocs}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}

      {customProps.length > 0 && (
        <div className="mt-1 flex flex-col gap-1 border-t border-border/50 pt-2">
          {customProps.map(([k, v]) => {
            const displayVal = typeof v === "string" ? v : JSON.stringify(v);
            const isEditingThis = editingPropKey === k;
            return (
              <div className="flex items-center justify-between gap-2 text-xs" key={k}>
                <span className="w-24 shrink-0 truncate font-mono text-muted-foreground" title={k}>
                  {k}
                </span>
                <div className="flex min-w-0 flex-1 items-center justify-end gap-1">
                  {!isReadOnly && isEditingThis ? (
                    <input
                      autoFocus
                      className="h-7 min-w-0 flex-1 rounded border border-input bg-background px-1.5 text-right text-xs font-medium text-foreground outline-none"
                      onBlur={() => {
                        const nextVal = editingPropVal.trim();
                        if (nextVal !== displayVal) {
                          onUpdateProps({
                            ...(doc.properties ?? {}),
                            [k]: nextVal,
                          });
                        }
                        setEditingPropKey(null);
                      }}
                      onChange={(e) => setEditingPropVal(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing) return;
                        if (e.key === "Enter") {
                          e.preventDefault();
                          e.currentTarget.blur();
                        } else if (e.key === "Escape") {
                          e.preventDefault();
                          setEditingPropKey(null);
                        }
                      }}
                      placeholder={t("document.propertyValueEmptyPlaceholder")}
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
                        <span className="font-normal text-muted-foreground/60">
                          {t("document.propertyValueEmptyPlaceholder")}
                        </span>
                      )}
                    </button>
                  )}
                  {!isReadOnly && (
                    <button
                      aria-label={t("document.removePropertyAria", { key: k })}
                      className="cursor-pointer text-muted-foreground hover:text-destructive-foreground"
                      onClick={() => {
                        const next = { ...(doc.properties ?? {}) };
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
      )}

      {!isReadOnly && (availablePresets.length > 0 || !addPropOpen) && (
        <div className="flex flex-wrap items-center gap-1 pt-0.5">
          <Button
            onClick={() => setAddPropOpen((prev) => !prev)}
            size="xs"
            type="button"
            variant="ghost"
          >
            <AddIcon className="size-3" />
            {t("document.addProperty")}
          </Button>
          {availablePresets.map((preset) => (
            <Button
              key={preset.key}
              onClick={() => {
                const suggested = preset.suggestedValues?.[0] ?? "";
                onUpdateProps({
                  ...(doc.properties ?? {}),
                  [preset.key]: suggested,
                });
                setEditingPropKey(preset.key);
                setEditingPropVal(suggested);
              }}
              size="xs"
              type="button"
              variant="ghost"
            >
              <AddIcon className="size-3" />
              {t(preset.labelKey)}
            </Button>
          ))}
        </div>
      )}

      {!isReadOnly && addPropOpen && (
        <form
          className="flex flex-col gap-1.5 rounded-md border border-border/60 bg-background/60 p-2"
          noValidate
          onSubmit={(e) =>
            void addPropForm.handleSubmit((values) => {
              const k = values.key.trim();
              if (!k) return;
              onUpdateProps({
                ...(doc.properties ?? {}),
                [k]: values.value.trim(),
              });
              addPropForm.reset({ key: "", value: "" });
              setAddPropOpen(false);
            })(e)
          }
        >
          <Form {...addPropForm}>
            <div className="flex items-start gap-1.5">
              <FormField
                control={addPropForm.control}
                name="key"
                render={({ field }) => (
                  <FormItem className="w-28 gap-1">
                    <FormControl>
                      <Input
                        {...field}
                        className="h-7 w-full text-xs"
                        placeholder={t("document.propertyKeyPlaceholder")}
                        size="sm"
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={addPropForm.control}
                name="value"
                render={({ field }) => (
                  <FormItem className="min-w-0 flex-1 gap-1">
                    <FormControl>
                      <Input
                        {...field}
                        className="h-7 w-full text-xs"
                        placeholder={t("document.propertyValuePlaceholder")}
                        size="sm"
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>
            <div className="flex justify-end gap-1">
              <Button
                onClick={() => setAddPropOpen(false)}
                size="xs"
                type="button"
                variant="ghost"
              >
                {t("common.cancel")}
              </Button>
              <Button size="xs" type="submit" variant="secondary">
                {t("common.add")}
              </Button>
            </div>
          </Form>
        </form>
      )}
    </>
  );
}
