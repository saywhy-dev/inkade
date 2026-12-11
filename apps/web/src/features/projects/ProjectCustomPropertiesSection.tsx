import type { EntityPropertySchema, ProjectRecord, PropertyFieldDefinition } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadePropertySchemas } from "@inkade/sdk/react";
import { Button, Checkbox, DatePicker, Input, OptionalSelect } from "@inkade/ui";
import { DatabaseIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo } from "react";

export function mergeEntityPropertyFields(
  schemas: readonly EntityPropertySchema[],
  spaceId: ProjectRecord["spaceId"],
  projectId: ProjectRecord["id"],
): readonly PropertyFieldDefinition[] {
  const byKey = new Map<string, PropertyFieldDefinition>();
  const rank = (s: EntityPropertySchema): number => {
    if (s.scopeType === "workspace") return 0;
    if (s.scopeType === "space" && s.scopeId === spaceId) return 1;
    if (s.scopeType === "project" && s.scopeId === projectId) return 2;
    return -1;
  };
  const relevant = schemas
    .filter((s) => s.entityType === "project" && rank(s) >= 0)
    .sort((a, b) => rank(a) - rank(b));

  for (const schema of relevant) {
    for (const field of schema.fields) {
      byKey.set(field.key, field);
    }
  }
  return [...byKey.values()];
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
  readonly onChange: (nextVal: unknown) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  if (field.type === "checkbox") {
    return (
      <label className="flex items-center gap-2 text-xs text-foreground">
        <Checkbox
          checked={Boolean(value)}
          disabled={readonly}
          onCheckedChange={(checked) => onChange(Boolean(checked))}
        />
        <span>{Boolean(value) ? t("schema.checkboxEnabled") : t("schema.checkboxDisabled")}</span>
      </label>
    );
  }
  if (field.type === "select") {
    return (
      <OptionalSelect
        disabled={readonly}
        emptyLabel={t("common.clear")}
        onValueChange={(next) => onChange(next)}
        options={field.options.map((opt) => ({ value: opt.value, label: opt.label }))}
        placeholder={t("schema.selectOptionPlaceholder")}
        size="sm"
        value={typeof value === "string" ? value : null}
      />
    );
  }
  if (field.type === "number") {
    return (
      <Input
        disabled={readonly}
        onChange={(e) => {
          const raw = e.target.value.trim();
          onChange(raw === "" ? null : Number(raw));
        }}
        size="sm"
        type="number"
        value={typeof value === "number" ? String(value) : ""}
      />
    );
  }
  if (field.type === "date") {
    return (
      <DatePicker
        ariaLabel={field.label}
        disabled={readonly}
        onChange={(nextIso) => onChange(nextIso || null)}
        size="sm"
        value={typeof value === "string" ? value : ""}
      />
    );
  }
  return (
    <Input
      disabled={readonly}
      onChange={(e) => onChange(e.target.value || null)}
      placeholder={t("document.propertyValueEmptyPlaceholder")}
      size="sm"
      type={field.type === "url" ? "url" : "text"}
      value={typeof value === "string" ? value : ""}
    />
  );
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
  const schemasQuery = useInkadePropertySchemas({ entityType: "project" });
  const fields = useMemo(
    () => mergeEntityPropertyFields(schemasQuery.data ?? [], project.spaceId, project.id),
    [project.id, project.spaceId, schemasQuery.data],
  );

  const handleFieldChange = (key: string, nextVal: unknown): void => {
    const nextProps: Record<string, unknown> = { ...(project.properties ?? {}) };
    if (nextVal === null || nextVal === undefined || nextVal === "") {
      delete nextProps[key];
    } else {
      nextProps[key] = nextVal;
    }
    void onUpdateProperties(nextProps);
  };

  return (
    <section
      className="flex flex-col gap-3 rounded-xl border border-border/70 bg-card p-4"
      data-testid="project-properties-section"
    >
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
        <p className="rounded-lg border border-dashed border-border/70 px-3 py-4 text-center text-xs text-muted-foreground">
          {t("projects.propertiesEmpty")}
        </p>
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
