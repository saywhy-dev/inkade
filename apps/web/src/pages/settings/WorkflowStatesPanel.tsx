import type {
  CreateWorkflowStateInput,
  WorkflowStateRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useCreateWorkflowStateMutation,
  useDeleteWorkflowStateMutation,
  useInkadeWorkflowStates,
  useSessionCapabilities,
  useUpdateWorkflowStateMutation,
} from "@inkade/client-runtime";
import {
  Badge,
  Button,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  SettingsGroup,
  SPACE_COLOR_PALETTE,
  type SpaceColorName,
} from "@inkade/ui";
import { MoreHorizontalIcon, PencilIcon, PlusIcon, TrashIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useState } from "react";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { useSettingsSearchRegistry } from "./settings-search-context.tsx";
import { SettingsPanelStateShell, SettingsReadOnlyNotice } from "./SettingsPanelStateShell.tsx";
import { SettingsGroupSkeleton } from "./SettingsSkeletons.tsx";
import {
  WORKFLOW_CATEGORY_LABEL_KEYS,
  WorkflowStateFormDialog,
  type WorkflowStateFormDraft,
  WorkflowStateSafeDeleteDialog,
} from "./workflow-states/WorkflowStateDialogs.tsx";
import { WORKFLOW_SCOPE_TYPES } from "@inkade/core";

function WorkflowStateRow({
  state,
  canManage,
  onEdit,
  onDelete,
}: {
  readonly state: WorkflowStateRecord;
  readonly canManage: boolean;
  readonly onEdit: (state: WorkflowStateRecord) => void;
  readonly onDelete: (state: WorkflowStateRecord) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const swatch = SPACE_COLOR_PALETTE[state.color as SpaceColorName];
  return (
    <div
      className="flex min-w-0 items-start justify-between gap-2 px-4 py-2.5 sm:items-center sm:gap-3 sm:px-5"
      data-workflow-state-id={state.id}
    >
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-1">
        <span
          aria-hidden="true"
          className={`size-2.5 shrink-0 rounded-full ${swatch?.dotBg ?? "bg-muted-foreground"}`}
        />
        <span className="min-w-0 max-w-full truncate text-sm font-medium text-foreground">
          {state.name}
        </span>
        <Badge className="shrink-0" size="sm" variant="outline">
          {t(WORKFLOW_CATEGORY_LABEL_KEYS[state.category])}
        </Badge>
        <Badge className="shrink-0" size="sm" variant="secondary">
          {t(`entities.${state.scopeType}`)}
        </Badge>
        {state.isDefault ? (
          <Badge className="shrink-0" size="sm" variant="info">
            {t("settings.workflowStateDefaultBadge")}
          </Badge>
        ) : null}
      </div>

      {canManage ? (
        <Menu>
          <MenuTrigger
            render={
              <Button
                aria-label={t("common.moreActions")}
                className="shrink-0"
                data-testid={`workflow-state-menu-${state.id}`}
                size="icon-xs"
                title={t("common.moreActions")}
                variant="ghost"
              />
            }
          >
            <MoreHorizontalIcon />
          </MenuTrigger>
          <MenuPopup align="end">
            <MenuItem onClick={() => onEdit(state)}>
              <PencilIcon />
              <span>{t("common.edit")}</span>
            </MenuItem>
            <MenuSeparator />
            <MenuItem
              data-testid={`workflow-state-delete-${state.id}`}
              onClick={() => onDelete(state)}
              variant="destructive"
            >
              <TrashIcon />
              <span>{t("common.delete")}</span>
            </MenuItem>
          </MenuPopup>
        </Menu>
      ) : null}
    </div>
  );
}

function useWorkflowStateMutations({
  onSaved,
  onDeleted,
}: {
  readonly onSaved: () => void;
  readonly onDeleted: () => void;
}) {
  const { t } = useInkadeTranslation();
  const createMutation = useCreateWorkflowStateMutation({
    onSuccess: () => {
      onSaved();
      inkadeNotifier.success(t("settings.workflowStateSavedToast"));
    },
    onError: (err) => inkadeNotifier.error(t("settings.workflowStateSaveFailedToast"), err),
  });
  const updateMutation = useUpdateWorkflowStateMutation({
    onSuccess: () => {
      onSaved();
      inkadeNotifier.success(t("settings.workflowStateSavedToast"));
    },
    onError: (err) => inkadeNotifier.error(t("settings.workflowStateSaveFailedToast"), err),
  });
  const deleteMutation = useDeleteWorkflowStateMutation({
    onSuccess: () => {
      onDeleted();
      inkadeNotifier.success(t("settings.workflowStateDeletedToast"));
    },
    onError: (err) => inkadeNotifier.error(t("settings.workflowStateDeleteFailedToast"), err),
  });

  const saveState = (
    editingState: WorkflowStateRecord | null,
    draft: WorkflowStateFormDraft,
    nextPosition: number,
  ): void => {
    if (editingState) {
      updateMutation.mutate({
        stateId: editingState.id,
        input: {
          name: draft.name.trim(),
          category: draft.category,
          color: draft.color,
          isDefault: draft.isDefault,
        },
      });
      return;
    }
    const payload: CreateWorkflowStateInput = {
      scopeType: draft.scopeType,
      ...(draft.scopeType !== WORKFLOW_SCOPE_TYPES.byKey.Workspace && draft.scopeId
        ? { scopeId: draft.scopeId as CreateWorkflowStateInput["scopeId"] }
        : {}),
      name: draft.name.trim(),
      category: draft.category,
      color: draft.color,
      position: nextPosition,
      isDefault: draft.isDefault,
    };
    createMutation.mutate(payload);
  };

  return { createMutation, updateMutation, deleteMutation, saveState };
}

export function WorkflowStatesPanel(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const capabilities = useSessionCapabilities();
  const canManageStates = !capabilities.isOperatorReadOnly;
  const registry = useSettingsSearchRegistry();
  const statesQuery = useInkadeWorkflowStates();
  const states = useMemo(
    () => [...(statesQuery.data ?? [])].sort((a, b) => a.position - b.position),
    [statesQuery.data],
  );

  const [formOpen, setFormOpen] = useState(false);
  const [editingState, setEditingState] = useState<WorkflowStateRecord | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<WorkflowStateRecord | null>(null);

  const { createMutation, updateMutation, deleteMutation, saveState } = useWorkflowStateMutations({
    onSaved: () => setFormOpen(false),
    onDeleted: () => setDeleteTarget(null),
  });

  const fallbackCandidates = useMemo(
    () => (deleteTarget ? states.filter((s) => s.id !== deleteTarget.id) : []),
    [deleteTarget, states],
  );

  return (
    <div data-setting-id="workflow-states" ref={(el) => registry?.registerSettingAnchor("workflow-states", el)}>
      <SettingsGroup
        action={
          canManageStates ? (
            <Button
              data-testid="workflow-state-add-btn"
              onClick={() => {
                setEditingState(null);
                setFormOpen(true);
              }}
              size="sm"
              variant="outline"
            >
              <PlusIcon />
              <span>{t("settings.workflowStateAddBtn")}</span>
            </Button>
          ) : undefined
        }
        description={t("settings.workflowStatesDesc")}
        title={t("settings.workflowStatesTitle")}
      >
        {!canManageStates && !statesQuery.isPending && !statesQuery.isError ? (
          <SettingsReadOnlyNotice testId="workflow-states-panel-readonly-hint" />
        ) : null}
        <SettingsPanelStateShell
          emptyLabel={t("settings.workflowStateEmpty")}
          emptyTestId="workflow-states-panel-empty"
          error={statesQuery.error}
          errorTestId="workflow-states-panel-error"
          isEmpty={states.length === 0}
          isError={statesQuery.isError}
          isPending={statesQuery.isPending}
          onRetry={() => {
            void statesQuery.refetch();
          }}
          skeleton={<SettingsGroupSkeleton rows={3} variant="space" />}
        >
          {states.map((state) => (
            <WorkflowStateRow
              canManage={canManageStates}
              key={state.id}
              onDelete={setDeleteTarget}
              onEdit={(item) => {
                setEditingState(item);
                setFormOpen(true);
              }}
              state={state}
            />
          ))}
        </SettingsPanelStateShell>
      </SettingsGroup>

      <WorkflowStateFormDialog
        editing={editingState}
        onOpenChange={setFormOpen}
        onSubmit={(draft) => saveState(editingState, draft, states.length * 10)}
        open={formOpen}
        pending={createMutation.isPending || updateMutation.isPending}
      />

      <WorkflowStateSafeDeleteDialog
        candidates={fallbackCandidates}
        onClose={() => setDeleteTarget(null)}
        onConfirm={(stateId, fallbackStateId) =>
          deleteMutation.mutate({ stateId, input: { fallbackStateId } })
        }
        pending={deleteMutation.isPending}
        target={deleteTarget}
      />
    </div>
  );
}
