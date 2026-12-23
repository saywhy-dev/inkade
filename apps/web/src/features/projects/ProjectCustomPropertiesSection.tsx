import type { EntityPropertySchema, ProjectRecord, PropertyFieldDefinition } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadePropertySchemas } from "@inkade/client-runtime";
import { Button, Checkbox, DatePicker, Input, OptionalSelect } from "@inkade/ui";
import { DatabaseIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useMemo, useState } from "react";
import { isImeReactKeyEvent } from "../../lib/shortcuts.ts";
import { CORE_ENTITY_TYPES, PROPERTY_FIELD_TYPES, PROPERTY_SCHEMA_SCOPE_TYPES } from "@inkade/core";

function mergeEntityPropertyFields(
  schemas: readonly EntityPropertySchema[],
  spaceId: ProjectRecord["spaceId"],
  projectId: ProjectRecord["id"],
): readonly PropertyFieldDefinition[] {
  const byKey = new Map<string, PropertyFieldDefinition>();
  const rank = (s: EntityPropertySchema): number => {
    if (s.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Workspace) return 0;
    if (s.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Space && s.scopeId === spaceId) return 1;
    if (s.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Project && s.scopeId === projectId) return 2;
    return -1;
  };
  const relevant = schemas
    .filter((s) => s.entityType === CORE_ENTITY_TYPES.byKey.Project && rank(s) >= 0)
    .sort((a, b) => rank(a) - rank(b));

  for (const schema of relevant) {
    for (const field of schema.fields) {
      byKey.set(field.key, field);
    }
  }
  return [...byKey.values()];
}

function toDraftString(value: unknown): string {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return "";
}

function buildNextProjectProperties(
  current: Record<string, unknown> | null | undefined,
  key: string,
  nextVal: unknown,
): Record<string, unknown> {
  const nextProps: Record<string, unknown> = { ...(current ?? {}) };
  if (nextVal === null || nextVal === undefined || nextVal === "") {
    delete nextProps[key];
  } else {
    nextProps[key] = nextVal;
  }
  return nextProps;
}

/** Batched text/number input: keystrokes stay local and commit once on blur or non-IME Enter. */
function ProjectBatchedPropertyInput({
  field,
  value,
  readonly,
  onCommit,
}: {
  readonly field: PropertyFieldDefinition;
  readonly value: unknown;
  readonly readonly: boolean;
  readonly onCommit: (nextVal: unknown) => Promise<void>;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const committed = toDraftString(value);
  const [draft, setDraft] = useState(committed);
  const [saveFailed, setSaveFailed] = useState(false);

  useEffect(() => {
    setDraft(committed);
  }, [committed]);

  const commit = (): void => {
    const trimmed = draft.trim();
    if (trimmed === committed.trim()) {
      setDraft(committed);
      setSaveFailed(false);
      return;
    }
    if (field.type === PROPERTY_FIELD_TYPES.byKey.Number && trimmed !== "") {
      const parsed = Number(trimmed);
      if (!Number.isFinite(parsed)) {
        setSaveFailed(true);
        return;
      }
      void onCommit(parsed).then(
        () => setSaveFailed(false),
        () => {
          setDraft(committed);
          setSaveFailed(true);
        },
      );
      return;
    }
    void onCommit(trimmed === "" ? null : trimmed).then(
      () => setSaveFailed(false),
      () => {
        setDraft(committed);
        setSaveFailed(true);
      },
    );
  };

  return (
    <div className="flex flex-col gap-1">
      <Input
        aria-invalid={saveFailed}
        disabled={readonly}
        onBlur={commit}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || isImeReactKeyEvent(event)) return;
          event.preventDefault();
          event.currentTarget.blur();
        }}
        placeholder={t("document.propertyValueEmptyPlaceholder")}
        size="sm"
        type={field.type === PROPERTY_FIELD_TYPES.byKey.Number ? "number" : field.type === PROPERTY_FIELD_TYPES.byKey.Url ? "url" : "text"}
        value={draft}
      />
      {saveFailed ? (
        <span className="text-[11px] text-destructive-text" role="alert">
          {t("projects.propertySaveFailed")}
        </span>
      ) : null}
    </div>
  );
}

function ProjectPropertyFieldEditor({
  field,
  value,
  readonly,
  onChange,
}: {
  readonly field: PropertyFieldDefinition;
  readonly value: unknown;
  readonly readonly: boolean;
  readonly onChange: (nextVal: unknown) => Promise<void>;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (field.type === PROPERTY_FIELD_TYPES.byKey.Checkbox) {
    return (
      <label className="flex items-center gap-2 text-xs text-foreground">
        <Checkbox
          checked={Boolean(value)}
          disabled={readonly}
          onCheckedChange={(checked) => void onChange(Boolean(checked)).catch(() => undefined)}
        />
        <span>{Boolean(value) ? t("schema.checkboxEnabled") : t("schema.checkboxDisabled")}</span>
      </label>
    );
  }
  if (field.type === PROPERTY_FIELD_TYPES.byKey.Select) {
    return (
      <OptionalSelect
        disabled={readonly}
        emptyLabel={t("common.clear")}
        onValueChange={(next) => void onChange(next).catch(() => undefined)}
        options={field.options.map((opt) => ({ value: opt.value, label: opt.label }))}
        placeholder={t("schema.selectOptionPlaceholder")}
        size="sm"
        value={typeof value === "string" ? value : null}
      />
    );
  }
  if (field.type === PROPERTY_FIELD_TYPES.byKey.Number || field.type === PROPERTY_FIELD_TYPES.byKey.Url || field.type === PROPERTY_FIELD_TYPES.byKey.Text) {
    return (
      <ProjectBatchedPropertyInput
        field={field}
        onCommit={async (nextVal) => onChange(nextVal)}
        readonly={readonly}
        value={value}
      />
    );
  }
  if (field.type === PROPERTY_FIELD_TYPES.byKey.Date) {
    return (
      <DatePicker
        ariaLabel={field.label}
        disabled={readonly}
        onChange={(nextIso) => void onChange(nextIso || null).catch(() => undefined)}
        size="sm"
        value={typeof value === "string" ? value : ""}
      />
    );
  }
  return null;
}

export interface ProjectCustomPropertiesSectionProps {
  readonly project: ProjectRecord;
  readonly readonly: boolean;
  readonly onUpdateProperties: (nextProperties: Record<string, unknown>) => Promise<void>;
  readonly onOpenSchemaDialog: () => void;
}

export function ProjectCustomPropertiesSection({
  project,
  readonly,
  onUpdateProperties,
  onOpenSchemaDialog,
}: ProjectCustomPropertiesSectionProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const schemasQuery = useInkadePropertySchemas({ entityType: CORE_ENTITY_TYPES.byKey.Project });
  const fields = useMemo(
    () => mergeEntityPropertyFields(schemasQuery.data ?? [], project.spaceId, project.id),
    [project.id, project.spaceId, schemasQuery.data],
  );

  const handleFieldChange = async (key: string, nextVal: unknown): Promise<void> => {
    await onUpdateProperties(buildNextProjectProperties(project.properties, key, nextVal));
  };

  return (
    <section className="flex flex-col gap-3" data-testid="project-properties-section">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-foreground">{t("projects.propertiesTitle")}</h2>
        {!readonly ? (
          <Button
            data-testid="project-schema-btn"
            onClick={onOpenSchemaDialog}
            size="xs"
            type="button"
            variant="outline"
          >
            <DatabaseIcon className="size-3.5" />
            <span>{t("projects.editSchemaBtn")}</span>
          </Button>
        ) : null}
      </div>

      {fields.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t("projects.propertiesEmpty")}</p>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {fields.map((field) => (
            <div className="flex flex-col gap-1" key={field.key}>
              <span className="text-xs font-medium text-muted-foreground">{field.label}</span>
              <ProjectPropertyFieldEditor
                field={field}
                onChange={(val) => handleFieldChange(field.key, val)}
                readonly={readonly}
                value={project.properties?.[field.key]}
              />
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
