import type {
  PropertyFieldDefinition,
  PropertyFieldType,
  SpaceId,
  TemplateId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeSpaceSchema, useUpsertSpaceSchemaMutation } from "@inkade/sdk/react";
import {
  Button,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "@inkade/ui";
import { AddIcon } from "@solar-icons/react/linear/add";
import { DatabaseIcon } from "@solar-icons/react/linear/database";
import { DisketteIcon } from "@solar-icons/react/linear/diskette";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { inkadeNotifier } from "./notifier.ts";
import {
  createEmptyFieldDraft,
  EMPTY_SCHEMA_FIELDS,
  toDraft,
  toFieldDefinition,
  trySanitizeFieldKey,
  validateSpaceSchemaDrafts,
  type EditableFieldDraft,
} from "./schema/schema-draft-utils.ts";
import { SchemaFieldRow } from "./schema/SchemaFieldRow.tsx";

export { validateSpaceSchemaDrafts };

export interface SpaceSchemaEditorProps {
  readonly fields: readonly PropertyFieldDefinition[];
  readonly saving?: boolean | undefined;
  readonly readOnly?: boolean | undefined;
  readonly onSave: (fields: readonly PropertyFieldDefinition[]) => Promise<void> | void;
}

export function SpaceSchemaEditor({
  fields,
  saving = false,
  readOnly = false,
  onSave,
}: SpaceSchemaEditorProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [drafts, setDrafts] = useState<readonly EditableFieldDraft[]>(() =>
    fields.map((f, idx) => toDraft(f, idx)),
  );
  const [rowErrors, setRowErrors] = useState<Readonly<Record<string, string>>>({});
  const touchedKeyIdsRef = useRef<Set<string>>(new Set());
  const prevFieldsRef = useRef<readonly PropertyFieldDefinition[]>(fields);

  useEffect(() => {
    if (prevFieldsRef.current === fields) {
      return;
    }
    prevFieldsRef.current = fields;
    setDrafts(fields.map((f, idx) => toDraft(f, idx)));
    setRowErrors({});
    touchedKeyIdsRef.current.clear();
  }, [fields]);

  const typeLabels: Readonly<Record<PropertyFieldType, string>> = useMemo(
    () => ({
      text: t("schema.types.text"),
      number: t("schema.types.number"),
      select: t("schema.types.select"),
      multi_select: t("schema.types.multi_select"),
      date: t("schema.types.date"),
      checkbox: t("schema.types.checkbox"),
      url: t("schema.types.url"),
      relation_doc: t("schema.types.relation_doc"),
    }),
    [t],
  );

  const clearRowError = (localId: string): void => {
    setRowErrors((prev) => {
      if (!prev[localId]) return prev;
      const copy = { ...prev };
      delete copy[localId];
      return copy;
    });
  };

  const handleReorder = (fromIdx: number, toIdx: number): void => {
    setDrafts((prev) => {
      const next = [...prev];
      const [moved] = next.splice(fromIdx, 1);
      if (!moved) return prev;
      next.splice(toIdx, 0, moved);
      return next;
    });
  };

  const handleAddField = (): void => {
    setDrafts((prev) => [...prev, createEmptyFieldDraft(prev.length)]);
  };

  const handleSave = async (): Promise<void> => {
    const errors = validateSpaceSchemaDrafts(drafts, t);
    if (Object.keys(errors).length > 0) {
      setRowErrors(errors);
      return;
    }
    setRowErrors({});
    const normalized = drafts.map((d, idx) => toFieldDefinition(d, idx));
    try {
      await onSave(normalized);
    } catch {
      // Failure toast is handled by the caller's mutation onError handler.
    }
  };

  return (
    <div className="flex flex-col gap-3" data-testid="space-schema-editor">
      {drafts.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-xs text-muted-foreground">
          {t("schema.emptyFields")}
        </div>
      ) : (
        <div className="flex flex-col gap-2.5">
          {drafts.map((draft, idx) => (
            <SchemaFieldRow
              draft={draft}
              error={rowErrors[draft.localId]}
              index={idx}
              key={draft.localId}
              onChange={(next) => {
                if (next.key !== draft.key) {
                  touchedKeyIdsRef.current.add(draft.localId);
                } else if (next.label !== draft.label && !touchedKeyIdsRef.current.has(draft.localId)) {
                  next = { ...next, key: trySanitizeFieldKey(next.label) };
                }
                clearRowError(draft.localId);
                setDrafts((prev) => prev.map((item, i) => (i === idx ? next : item)));
              }}
              onRemove={() => {
                touchedKeyIdsRef.current.delete(draft.localId);
                clearRowError(draft.localId);
                setDrafts((prev) => prev.filter((_, i) => i !== idx));
              }}
              onReorder={handleReorder}
              readOnly={readOnly}
              typeLabels={typeLabels}
            />
          ))}
        </div>
      )}

      {!readOnly && (
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <Button onClick={handleAddField} size="xs" type="button" variant="outline">
            <AddIcon className="size-3.5" />
            <span>{t("schema.addFieldButton")}</span>
          </Button>
          <Button
            loading={saving}
            onClick={() => void handleSave()}
            size="xs"
            type="button"
          >
            <DisketteIcon className="size-3.5" />
            <span>{t("schema.saveSchemaButton")}</span>
          </Button>
        </div>
      )}
    </div>
  );
}

export interface SpaceSchemaDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly spaceId: SpaceId;
  readonly spaceName: string;
  readonly templateId?: TemplateId | undefined;
  readonly readOnly?: boolean | undefined;
}

export function SpaceSchemaDialog({
  open,
  onOpenChange,
  spaceId,
  spaceName,
  templateId,
  readOnly = false,
}: SpaceSchemaDialogProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const notifier = inkadeNotifier;
  const schemaQuery = useInkadeSpaceSchema(open ? spaceId : undefined, templateId);
  const upsertMutation = useUpsertSpaceSchemaMutation({
    onSuccess: () => {
      notifier.success(t("schema.savedToast"));
      onOpenChange(false);
    },
    onError: (err) => notifier.error(t("schema.saveFailedToast"), err),
  });

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <DatabaseIcon className="size-4 text-primary" />
            <span>
              {t("schema.drawerTitle")} · {spaceName}
            </span>
          </DialogTitle>
          <DialogDescription>{t("schema.drawerSubtitle")}</DialogDescription>
        </DialogHeader>
        <DialogPanel className="max-h-[70vh] overflow-y-auto">
          <SpaceSchemaEditor
            fields={schemaQuery.data?.fields ?? EMPTY_SCHEMA_FIELDS}
            onSave={async (fields) => {
              await upsertMutation.mutateAsync({
                spaceId,
                input: templateId ? { templateId, fields: [...fields] } : { fields: [...fields] },
              });
            }}
            readOnly={readOnly}
            saving={upsertMutation.isPending}
          />
        </DialogPanel>
        <DialogFooter>
          <Button onClick={() => onOpenChange(false)} type="button" variant="outline">
            {t("common.close")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
