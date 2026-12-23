import {
  CORE_ENTITY_TYPES,
  PROPERTY_SCHEMA_SCOPE_TYPES,
  type EntityType,
  type ProjectId,
  type PropertyFieldDefinition,
  type PropertyFieldType,
  type PropertySchemaScopeType,
  type SpaceId,
  type TemplateId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadePropertySchemas, useLocalFirstEntityPropertyMutations } from "@inkade/client-runtime";
import {
  Button,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  EmptyState,
  SegmentedControl,
  SegmentedControlItem,
} from "@inkade/ui";
import { DatabaseIcon, PlusIcon, SaveIcon } from "@inkade/ui/icons";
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

function useSpaceSchemaDraftController(
  fields: readonly PropertyFieldDefinition[],
  onSave: (fields: readonly PropertyFieldDefinition[]) => Promise<void> | void,
) {
  const { t } = useInkadeTranslation();
  const [drafts, setDrafts] = useState<readonly EditableFieldDraft[]>(() =>
    fields.map((f, idx) => toDraft(f, idx)),
  );
  const [rowErrors, setRowErrors] = useState<Readonly<Record<string, string>>>({});
  const touchedKeyIdsRef = useRef<Set<string>>(new Set());
  const isDirtyRef = useRef(false);
  const fieldsSignature = useMemo(() => JSON.stringify(fields), [fields]);
  const prevSignatureRef = useRef(fieldsSignature);

  useEffect(() => {
    if (prevSignatureRef.current === fieldsSignature) return;
    // Preserve unsaved local edits when background refetches deliver a new fields array.
    if (isDirtyRef.current) return;
    prevSignatureRef.current = fieldsSignature;
    setDrafts(fields.map((f, idx) => toDraft(f, idx)));
    setRowErrors({});
    touchedKeyIdsRef.current.clear();
  }, [fields, fieldsSignature]);

  const clearRowError = (localId: string): void => {
    setRowErrors((prev) => {
      if (!prev[localId]) return prev;
      const copy = { ...prev };
      delete copy[localId];
      return copy;
    });
  };

  const handleReorder = (fromIdx: number, toIdx: number): void => {
    isDirtyRef.current = true;
    setDrafts((prev) => {
      const next = [...prev];
      const [moved] = next.splice(fromIdx, 1);
      if (!moved) return prev;
      next.splice(toIdx, 0, moved);
      return next;
    });
  };

  const handleChangeDraft = (idx: number, prevDraft: EditableFieldDraft, nextDraft: EditableFieldDraft): void => {
    let resolved = nextDraft;
    if (resolved.key !== prevDraft.key) {
      touchedKeyIdsRef.current.add(prevDraft.localId);
    } else if (
      resolved.label !== prevDraft.label &&
      !touchedKeyIdsRef.current.has(prevDraft.localId)
    ) {
      resolved = { ...resolved, key: trySanitizeFieldKey(resolved.label) };
    }
    isDirtyRef.current = true;
    clearRowError(prevDraft.localId);
    setDrafts((prev) => prev.map((item, i) => (i === idx ? resolved : item)));
  };

  const handleRemoveDraft = (idx: number, localId: string): void => {
    isDirtyRef.current = true;
    touchedKeyIdsRef.current.delete(localId);
    clearRowError(localId);
    setDrafts((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleAddField = (): void => {
    isDirtyRef.current = true;
    setDrafts((prev) => [...prev, createEmptyFieldDraft(prev.length)]);
  };

  const handleSave = async (): Promise<void> => {
    const errors = validateSpaceSchemaDrafts(drafts, t);
    if (Object.keys(errors).length > 0) {
      setRowErrors(errors);
      return;
    }
    setRowErrors({});
    try {
      const nextFields = drafts.map((d, idx) => toFieldDefinition(d, idx));
      await onSave(nextFields);
      isDirtyRef.current = false;
      prevSignatureRef.current = JSON.stringify(nextFields);
    } catch {
      // Failure toast is handled by the caller's mutation onError handler.
    }
  };

  return {
    drafts,
    rowErrors,
    handleReorder,
    handleChangeDraft,
    handleRemoveDraft,
    handleAddField,
    handleSave,
  };
}

export function SpaceSchemaEditor({
  fields,
  saving = false,
  readOnly = false,
  onSave,
}: SpaceSchemaEditorProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const {
    drafts,
    rowErrors,
    handleReorder,
    handleChangeDraft,
    handleRemoveDraft,
    handleAddField,
    handleSave,
  } = useSpaceSchemaDraftController(fields, onSave);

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

  return (
    <div className="flex flex-col gap-3" data-testid="space-schema-editor">
      {drafts.length === 0 ? (
        <EmptyState
          className="px-4 py-6"
          density="compact"
          description={t("schema.emptyFields")}
          surface="dashed"
        />
      ) : (
        <div className="flex flex-col gap-2.5">
          {drafts.map((draft, idx) => (
            <SchemaFieldRow
              draft={draft}
              error={rowErrors[draft.localId]}
              index={idx}
              key={draft.localId}
              onChange={(next) => handleChangeDraft(idx, draft, next)}
              onRemove={() => handleRemoveDraft(idx, draft.localId)}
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
            <PlusIcon className="size-3.5" />
            <span>{t("schema.addFieldButton")}</span>
          </Button>
          <Button loading={saving} onClick={() => void handleSave()} size="xs" type="button">
            <SaveIcon className="size-3.5" />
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
  readonly entityType?: EntityType | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly templateId?: TemplateId | undefined;
  readonly readOnly?: boolean | undefined;
}

const DIALOG_ENTITY_TYPE_OPTIONS = [
  CORE_ENTITY_TYPES.byKey.Document,
  CORE_ENTITY_TYPES.byKey.Task,
  CORE_ENTITY_TYPES.byKey.Project,
] as const;

export function SpaceSchemaDialog({
  open,
  onOpenChange,
  spaceId,
  spaceName,
  entityType: initialEntityType,
  projectId,
  templateId,
  readOnly = false,
}: SpaceSchemaDialogProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [selectedEntityType, setSelectedEntityType] = useState<EntityType>(
    initialEntityType ?? "document",
  );
  useEffect(() => {
    if (open) setSelectedEntityType(initialEntityType ?? "document");
  }, [initialEntityType, open]);

  const allowEntitySwitch = !templateId && initialEntityType === undefined;
  const entityType: EntityType = allowEntitySwitch
    ? selectedEntityType
    : (initialEntityType ?? "document");

  let scopeType: PropertySchemaScopeType = PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Space;
  let scopeId: string = spaceId;
  if (templateId) {
    scopeType = PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Template;
    scopeId = templateId;
  } else if (projectId && entityType === CORE_ENTITY_TYPES.byKey.Project) {
    scopeType = PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Project;
    scopeId = projectId;
  }

  const schemasQuery = useInkadePropertySchemas(
    { entityType, scopeType, scopeId },
    { enabled: open },
  );
  const matchedSchema = useMemo(
    () =>
      (schemasQuery.data ?? []).find(
        (s) => s.entityType === entityType && s.scopeType === scopeType && s.scopeId === scopeId,
      ),
    [entityType, schemasQuery.data, scopeId, scopeType],
  );
  const currentFields = matchedSchema?.fields ?? EMPTY_SCHEMA_FIELDS;

  const { upsertPropertySchema: upsertMutation } = useLocalFirstEntityPropertyMutations();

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
        <DialogPanel className="flex max-h-[70vh] flex-col gap-3 overflow-y-auto">
          {allowEntitySwitch ? (
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-2">
              <span className="text-xs font-medium text-muted-foreground">
                {t("settings.allowedEntityTypesLabel")}
              </span>
              <SegmentedControl size="sm">
                {DIALOG_ENTITY_TYPE_OPTIONS.map((kind) => (
                  <SegmentedControlItem
                    data-testid={`schema-dialog-entity-${kind}`}
                    key={kind}
                    onClick={() => setSelectedEntityType(kind)}
                    pressed={entityType === kind}
                  >
                    {t(`entities.${kind}`)}
                  </SegmentedControlItem>
                ))}
              </SegmentedControl>
            </div>
          ) : null}
          {open ? (
            <SpaceSchemaEditor
              fields={currentFields}
              key={`${entityType}:${scopeType}:${scopeId}`}
              onSave={async (nextFields) => {
                try {
                  await upsertMutation.mutateAsync({
                    ...(matchedSchema ? { schemaId: matchedSchema.id } : {}),
                    input: {
                      entityType,
                      scopeType,
                      scopeId,
                      spaceId,
                      fields: [...nextFields],
                    },
                  });
                  inkadeNotifier.success(t("schema.savedToast"));
                  onOpenChange(false);
                } catch (err) {
                  inkadeNotifier.error(t("schema.saveFailedToast"), err);
                  throw err;
                }
              }}
              readOnly={readOnly}
              saving={upsertMutation.isPending}
            />
          ) : null}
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
