import {
  WORKFLOW_STATE_CATEGORIES,
  type WorkflowScopeType,
  type WorkflowStateCategory,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Input,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SPACE_COLOR_NAMES,
  SPACE_COLOR_PALETTE,
  type SpaceColorName,
  Switch,
} from "@inkade/ui";
import { CheckIcon } from "@inkade/ui/icons";
import type React from "react";

export const WORKFLOW_CATEGORY_LABEL_KEYS: Readonly<
  Record<WorkflowStateCategory, `settings.workflowStateCategory${Capitalize<WorkflowStateCategory>}`>
> = {
  triage: "settings.workflowStateCategoryTriage",
  backlog: "settings.workflowStateCategoryBacklog",
  unstarted: "settings.workflowStateCategoryUnstarted",
  started: "settings.workflowStateCategoryStarted",
  completed: "settings.workflowStateCategoryCompleted",
  canceled: "settings.workflowStateCategoryCanceled",
};

export interface WorkflowStateFormDraft {
  readonly name: string;
  readonly category: WorkflowStateCategory;
  readonly color: SpaceColorName;
  readonly scopeType: WorkflowScopeType;
  readonly scopeId: string;
  readonly isDefault: boolean;
}

interface ScopeTargetOption {
  readonly id: string;
  readonly label: string;
}

function WorkflowStateScopeFields({
  draft,
  editing,
  scopeOptions,
  firstSpaceId,
  firstProjectId,
  onPatchDraft,
}: {
  readonly draft: WorkflowStateFormDraft;
  readonly editing: boolean;
  readonly scopeOptions: readonly ScopeTargetOption[];
  readonly firstSpaceId: string;
  readonly firstProjectId: string;
  readonly onPatchDraft: (updater: (prev: WorkflowStateFormDraft) => WorkflowStateFormDraft) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-foreground">
            {t("settings.workflowStateCategoryLabel")}
          </span>
          <Select<WorkflowStateCategory>
            onValueChange={(v) => {
              if (v) onPatchDraft((p) => ({ ...p, category: v }));
            }}
            value={draft.category}
          >
            <SelectTrigger aria-label={t("settings.workflowStateCategoryLabel")} size="sm">
              <SelectValue>{t(WORKFLOW_CATEGORY_LABEL_KEYS[draft.category])}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {WORKFLOW_STATE_CATEGORIES.map((cat) => (
                <SelectItem key={cat} value={cat}>
                  {t(WORKFLOW_CATEGORY_LABEL_KEYS[cat])}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>

        {!editing ? (
          <div className="flex flex-col gap-1">
            <span className="text-xs font-medium text-foreground">
              {t("settings.workflowStateScopeLabel")}
            </span>
            <Select<WorkflowScopeType>
              onValueChange={(v) => {
                if (!v) return;
                const firstId =
                  v === "space" ? firstSpaceId : v === "project" ? firstProjectId : "";
                onPatchDraft((p) => ({ ...p, scopeType: v, scopeId: firstId }));
              }}
              value={draft.scopeType}
            >
              <SelectTrigger aria-label={t("settings.workflowStateScopeLabel")} size="sm">
                <SelectValue>{t(`entities.${draft.scopeType}`)}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="workspace">{t("entities.workspace")}</SelectItem>
                <SelectItem value="space">{t("entities.space")}</SelectItem>
                <SelectItem value="project">{t("entities.project")}</SelectItem>
              </SelectPopup>
            </Select>
          </div>
        ) : null}
      </div>

      {!editing && draft.scopeType !== "workspace" && scopeOptions.length > 0 ? (
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-foreground">
            {t(`entities.${draft.scopeType}`)}
          </span>
          <Select
            onValueChange={(v) => {
              if (v) onPatchDraft((p) => ({ ...p, scopeId: v }));
            }}
            value={draft.scopeId}
          >
            <SelectTrigger size="sm">
              <SelectValue>
                {scopeOptions.find((o) => o.id === draft.scopeId)?.label ?? ""}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {scopeOptions.map((opt) => (
                <SelectItem key={opt.id} value={opt.id}>
                  {opt.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
      ) : null}
    </>
  );
}

function WorkflowStateColorPicker({
  selectedColor,
  onSelectColor,
}: {
  readonly selectedColor: SpaceColorName;
  readonly onSelectColor: (color: SpaceColorName) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs font-medium text-foreground">
        {t("settings.workflowStateColorLabel")}
      </span>
      <div className="flex flex-wrap gap-1.5">
        {SPACE_COLOR_NAMES.map((colorName) => {
          const swatch = SPACE_COLOR_PALETTE[colorName];
          const selected = selectedColor === colorName;
          return (
            <button
              aria-label={colorName}
              aria-pressed={selected}
              className={`inline-flex size-6 cursor-pointer items-center justify-center rounded-full ${swatch.dotBg} ${
                selected ? "outline-2 outline-offset-2 outline-foreground/75" : ""
              }`}
              key={colorName}
              onClick={() => onSelectColor(colorName)}
              type="button"
            >
              {selected ? <CheckIcon className="size-3 text-white" /> : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function WorkflowStateFormFields({
  draft,
  editing,
  scopeOptions,
  firstSpaceId,
  firstProjectId,
  onPatchDraft,
}: {
  readonly draft: WorkflowStateFormDraft;
  readonly editing: boolean;
  readonly scopeOptions: readonly ScopeTargetOption[];
  readonly firstSpaceId: string;
  readonly firstProjectId: string;
  readonly onPatchDraft: (updater: (prev: WorkflowStateFormDraft) => WorkflowStateFormDraft) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <>
      <div className="flex flex-col gap-1">
        <span className="text-xs font-medium text-foreground">
          {t("settings.workflowStateNameLabel")}
        </span>
        <Input
          aria-label={t("settings.workflowStateNameLabel")}
          autoFocus
          data-testid="workflow-state-name-input"
          onChange={(e) => onPatchDraft((p) => ({ ...p, name: e.target.value }))}
          placeholder={t("settings.workflowStateNamePlaceholder")}
          required
          size="sm"
          value={draft.name}
        />
      </div>

      <WorkflowStateScopeFields
        draft={draft}
        editing={editing}
        firstProjectId={firstProjectId}
        firstSpaceId={firstSpaceId}
        onPatchDraft={onPatchDraft}
        scopeOptions={scopeOptions}
      />

      <WorkflowStateColorPicker
        onSelectColor={(color) => onPatchDraft((p) => ({ ...p, color }))}
        selectedColor={draft.color}
      />

      <label className="flex cursor-pointer items-center justify-between rounded-lg border px-3 py-2 text-xs">
        <span>{t("settings.workflowStateDefaultLabel")}</span>
        <Switch
          checked={draft.isDefault}
          onCheckedChange={(checked) => onPatchDraft((p) => ({ ...p, isDefault: Boolean(checked) }))}
        />
      </label>
    </>
  );
}
