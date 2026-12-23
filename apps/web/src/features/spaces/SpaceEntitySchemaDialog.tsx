import type {
  PropertyFieldDefinition,
  PropertySchemaScopeType,
  SpaceId,
  ProjectId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadePropertySchemas,
  useLocalFirstEntityPropertyMutations,
} from "@inkade/sdk/react";
import {
  Button,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  InlineCallout,
  SegmentedControl,
  SegmentedControlItem,
} from "@inkade/ui";
import { DatabaseIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useMemo, useState } from "react";
import { inkadeNotifier } from "../shell/notifier.ts";
import { SpaceSchemaEditor } from "../shell/SpaceSchemaEditor.tsx";
import { CORE_ENTITY_TYPES, PROPERTY_SCHEMA_SCOPE_TYPES } from "@inkade/core";

const EMPTY_SCHEMA_FIELDS: readonly PropertyFieldDefinition[] = [];
const EDITABLE_ENTITY_TYPES = [
  CORE_ENTITY_TYPES.byKey.Document,
  CORE_ENTITY_TYPES.byKey.Task,
  CORE_ENTITY_TYPES.byKey.Project,
] as const;
type SchemaEntityOption = (typeof EDITABLE_ENTITY_TYPES)[number];

export interface SpaceEntitySchemaDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly spaceId: SpaceId;
  readonly spaceName: string;
  readonly defaultEntityType?: SchemaEntityOption | undefined;
  readonly lockEntityType?: boolean | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly readOnly?: boolean | undefined;
}

type EntityLabelKey = "entities.document" | "entities.task" | "entities.project";

const ENTITY_LABEL_KEYS: Readonly<Record<SchemaEntityOption, EntityLabelKey>> = {
  document: "entities.document",
  task: "entities.task",
  project: "entities.project",
};

/**
 * V2 Entity Property Schema dialog supporting `document`, `task`, and `project` scopes
 * over `@inkade/sdk/react`'s `useInkadePropertySchemas` and `useLocalFirstEntityPropertyMutations`.
 */
export function SpaceEntitySchemaDialog({
  open,
  onOpenChange,
  spaceId,
  spaceName,
  defaultEntityType = "document",
  lockEntityType = false,
  projectId,
  readOnly = false,
}: SpaceEntitySchemaDialogProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [entityType, setEntityType] = useState<SchemaEntityOption>(defaultEntityType);

  useEffect(() => {
    if (open) setEntityType(defaultEntityType);
  }, [defaultEntityType, open]);

  const scopeType: PropertySchemaScopeType = projectId && entityType === CORE_ENTITY_TYPES.byKey.Project ? "project" : "space";
  const scopeId: string = scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Project && projectId ? projectId : spaceId;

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
      <DialogPopup className="max-w-2xl" data-testid="space-entity-schema-dialog">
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
          {!lockEntityType ? (
            <div className="flex min-w-0 flex-col gap-2 border-b border-border/50 pb-2 sm:flex-row sm:items-center sm:justify-between">
              <span className="shrink-0 text-xs font-medium text-muted-foreground">
                {t("spaceHub.schemaEntityTypeLabel")}
              </span>
              <SegmentedControl className="grid w-full grid-cols-3 sm:flex sm:w-auto" size="sm">
                {EDITABLE_ENTITY_TYPES.map((kind) => (
                  <SegmentedControlItem
                    className="min-w-0 justify-center px-2"
                    data-testid={`schema-entity-type-${kind}`}
                    key={kind}
                    onClick={() => setEntityType(kind)}
                    pressed={entityType === kind}
                  >
                    <span className="truncate">{t(ENTITY_LABEL_KEYS[kind])}</span>
                  </SegmentedControlItem>
                ))}
              </SegmentedControl>
            </div>
          ) : null}

          {currentFields.length > 0 ? (
            <InlineCallout
              className="text-xs"
              data-testid="space-schema-compat-hint"
              tone="warning"
            >
              {t("entities.spaceSchemaTypeCompatHint")}
            </InlineCallout>
          ) : null}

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
