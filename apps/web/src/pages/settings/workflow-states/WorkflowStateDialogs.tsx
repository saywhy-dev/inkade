import type {
  WorkflowStateId,
  WorkflowStateRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import { useInkadeProjects, useInkadeSpaces } from "@inkade/client-runtime";
import { useQuery } from "@tanstack/react-query";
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
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SPACE_COLOR_NAMES,
  type SpaceColorName,
} from "@inkade/ui";
import type React from "react";
import { useEffect, useMemo, useState } from "react";
import {
  WORKFLOW_CATEGORY_LABEL_KEYS,
  WorkflowStateFormFields,
  type WorkflowStateFormDraft,
} from "./WorkflowStateFormFields.tsx";
import { WORKFLOW_SCOPE_TYPES, PROPERTY_OPTION_COLORS, WORKFLOW_STATE_CATEGORIES } from "@inkade/core";

export { WORKFLOW_CATEGORY_LABEL_KEYS, type WorkflowStateFormDraft };

function getInitialDraft(editing: WorkflowStateRecord | null): WorkflowStateFormDraft {
  if (!editing) {
    return {
      name: "",
      category: WORKFLOW_STATE_CATEGORIES.byKey.Unstarted,
      color: PROPERTY_OPTION_COLORS.byKey.Indigo,
      scopeType: WORKFLOW_SCOPE_TYPES.byKey.Workspace,
      scopeId: "",
      isDefault: false,
    };
  }
  const colorName = SPACE_COLOR_NAMES.includes(editing.color as SpaceColorName)
    ? (editing.color as SpaceColorName)
    : "indigo";
  return {
    name: editing.name,
    category: editing.category,
    color: colorName,
    scopeType: editing.scopeType,
    scopeId: editing.scopeId ?? "",
    isDefault: editing.isDefault,
  };
}

export function WorkflowStateFormDialog({
  open,
  editing,
  pending,
  onOpenChange,
  onSubmit,
}: {
  readonly open: boolean;
  readonly editing: WorkflowStateRecord | null;
  readonly pending: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSubmit: (draft: WorkflowStateFormDraft) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const spacesQuery = useInkadeSpaces();
  const projectsQuery = useInkadeProjects({});
  const [draft, setDraft] = useState<WorkflowStateFormDraft>(() => getInitialDraft(editing));

  useEffect(() => {
    if (open) setDraft(getInitialDraft(editing));
  }, [editing, open]);

  const spaces = useMemo(() => (spacesQuery.data ?? []).filter((s) => !s.archivedAt), [spacesQuery.data]);
  const projects = useMemo(() => (projectsQuery.data ?? []).filter((p) => !p.archivedAt), [projectsQuery.data]);

  const canSubmit =
    Boolean(draft.name.trim()) &&
    (draft.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Workspace || Boolean(draft.scopeId.trim()));

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="max-w-md" data-testid="workflow-state-form-dialog">
        <DialogHeader>
          <DialogTitle>
            {editing ? t("settings.workflowStateEditTitle") : t("settings.workflowStateCreateTitle")}
          </DialogTitle>
          <DialogDescription>{t("settings.workflowStatesDesc")}</DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (canSubmit) onSubmit(draft);
          }}
        >
          <DialogPanel className="flex flex-col gap-3.5">
            <WorkflowStateFormFields
              draft={draft}
              editing={Boolean(editing)}
              firstProjectId={projects[0]?.id ?? ""}
              firstSpaceId={spaces[0]?.id ?? ""}
              onPatchDraft={setDraft}
              projects={projects}
              spaces={spaces}
            />
          </DialogPanel>
          <DialogFooter>
            <Button onClick={() => onOpenChange(false)} type="button" variant="outline">
              {t("common.cancel")}
            </Button>
            <Button disabled={!canSubmit} loading={pending} type="submit">
              {t("common.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

export function WorkflowStateSafeDeleteDialog({
  target,
  candidates,
  pending,
  onClose,
  onConfirm,
}: {
  readonly target: WorkflowStateRecord | null;
  readonly candidates: readonly WorkflowStateRecord[];
  readonly pending: boolean;
  readonly onClose: () => void;
  readonly onConfirm: (stateId: WorkflowStateId, fallbackStateId: WorkflowStateId) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const [fallbackStateId, setFallbackStateId] = useState<string>("");
  const preflightQuery = useQuery({
    queryKey: [...inkadeQueryKeys.taskPrefix(), "workflow-preflight", target?.id ?? null],
    queryFn: () =>
      client.tasks.listPage({
        statusId: target!.id,
        includeCompleted: true,
        includeTrashed: true,
        limit: 1,
      }),
    enabled: Boolean(target),
    retry: false,
    staleTime: 0,
  });

  useEffect(() => {
    setFallbackStateId("");
  }, [target]);

  const affectedTaskCount = useMemo(() => {
    if (!target || !preflightQuery.isSuccess) return null;
    const total = preflightQuery.data?.total;
    return typeof total === "number" && Number.isFinite(total) ? total : null;
  }, [preflightQuery.data?.total, preflightQuery.isSuccess, target]);

  const selectedLabel = candidates.find((c) => c.id === fallbackStateId)?.name;

  return (
    <Dialog onOpenChange={(open) => { if (!open) onClose(); }} open={Boolean(target)}>
      <DialogPopup className="max-w-md" data-testid="workflow-state-delete-dialog">
        <DialogHeader>
          <DialogTitle>{t("settings.workflowStateDeleteTitle")}</DialogTitle>
          <DialogDescription>
            {target
              ? t("settings.workflowStateDeleteStep1Desc", { name: target.name })
              : ""}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-3">
          {target ? (
            <InlineCallout
              testId="workflow-state-preflight-callout"
              tone={affectedTaskCount && affectedTaskCount > 0 ? "warning" : "info"}
            >
              {affectedTaskCount !== null
                ? t("settings.workflowStateDeleteTaskCount", { count: affectedTaskCount })
                : t("settings.workflowStateDeleteTaskCountUnknown")}
            </InlineCallout>
          ) : null}
          {candidates.length === 0 ? (
            <p className="text-xs text-destructive-text">{t("settings.workflowStateLastBlocked")}</p>
          ) : (
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-foreground">
                {t("settings.workflowStateFallbackLabel")}
              </span>
              <Select
                onValueChange={(val) => setFallbackStateId(val ?? "")}
                value={fallbackStateId}
              >
                <SelectTrigger
                  aria-label={t("settings.workflowStateFallbackLabel")}
                  data-testid="workflow-fallback-select"
                  size="sm"
                >
                  <SelectValue placeholder={t("settings.workflowStateFallbackPlaceholder")}>
                    {selectedLabel}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {candidates.map((candidate) => (
                    <SelectItem key={candidate.id} value={candidate.id}>
                      {`${candidate.name} (${t(WORKFLOW_CATEGORY_LABEL_KEYS[candidate.category])})`}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              {target && selectedLabel ? (
                <p
                  className="rounded-md border border-border/70 bg-muted/30 px-2.5 py-2 text-xs text-foreground"
                  data-testid="workflow-state-migration-preview"
                >
                  {affectedTaskCount !== null
                    ? t("settings.workflowStateDeleteMigrationPreview", {
                        count: affectedTaskCount,
                        from: target.name,
                        to: selectedLabel,
                      })
                    : t("settings.workflowStateDeleteMigrationPreviewUnknown", {
                        from: target.name,
                        to: selectedLabel,
                      })}
                </p>
              ) : null}
            </div>
          )}
        </DialogPanel>
        <DialogFooter>
          <Button onClick={onClose} type="button" variant="outline">
            {t("common.cancel")}
          </Button>
          <Button
            data-testid="workflow-state-delete-confirm"
            disabled={!target || !fallbackStateId || candidates.length === 0}
            loading={pending}
            onClick={() => {
              if (target && fallbackStateId) {
                onConfirm(target.id, fallbackStateId as WorkflowStateId);
              }
            }}
            type="button"
            variant="destructive"
          >
            {t("settings.workflowStateDeleteConfirmBtn")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
