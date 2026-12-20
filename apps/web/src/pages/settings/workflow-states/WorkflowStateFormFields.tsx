import {
  asProjectId,
  asSpaceId,
  WORKFLOW_SCOPE_TYPES,
  WORKFLOW_STATE_CATEGORIES,
  type ProjectRecord,
  type Space,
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
import { ProjectPicker } from "../../../features/shell/pickers/ProjectPicker.tsx";
import { SpacePicker } from "../../../features/shell/pickers/SpacePicker.tsx";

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

function WorkflowStateScopeFields({
  draft,
  editing,
  spaces,
  projects,
  firstSpaceId,
  firstProjectId,
  onPatchDraft,
}: {
  readonly draft: WorkflowStateFormDraft;
  readonly editing: boolean;
  readonly spaces: readonly Space[];
  readonly projects: readonly ProjectRecord[];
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
              {WORKFLOW_STATE_CATEGORIES.values.map((cat) => (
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
                  v === WORKFLOW_SCOPE_TYPES.byKey.Space ? firstSpaceId : v === WORKFLOW_SCOPE_TYPES.byKey.Project ? firstProjectId : "";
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

      {!editing && draft.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Space && spaces.length > 0 ? (
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-foreground">
            {t("entities.space")}
          </span>
          <SpacePicker
            ariaLabel={t("entities.space")}
            className="w-full"
            onChange={(nextSpaceId) => onPatchDraft((p) => ({ ...p, scopeId: nextSpaceId }))}
            size="sm"
            spaces={spaces}
            value={draft.scopeId ? asSpaceId(draft.scopeId) : null}
          />
        </div>
      ) : null}

      {!editing && draft.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Project && projects.length > 0 ? (
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-foreground">
            {t("entities.project")}
          </span>
          <ProjectPicker
            allowClear={false}
            ariaLabel={t("entities.project")}
            className="w-full"
            onChange={(nextProjectId) => {
              if (nextProjectId) onPatchDraft((p) => ({ ...p, scopeId: nextProjectId }));
            }}
            projects={projects}
            size="sm"
            value={draft.scopeId ? asProjectId(draft.scopeId) : null}
          />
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
  spaces,
  projects,
  firstSpaceId,
  firstProjectId,
  onPatchDraft,
}: {
  readonly draft: WorkflowStateFormDraft;
  readonly editing: boolean;
  readonly spaces: readonly Space[];
  readonly projects: readonly ProjectRecord[];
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
        projects={projects}
        spaces={spaces}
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
