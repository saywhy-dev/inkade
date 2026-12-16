import type {
  WorkflowStateId,
  WorkflowStateRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeProjects, useInkadeSpaces } from "@inkade/sdk/react";
import {
  Button,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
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

export { WORKFLOW_CATEGORY_LABEL_KEYS, type WorkflowStateFormDraft };

function getInitialDraft(editing: WorkflowStateRecord | null): WorkflowStateFormDraft {
  if (!editing) {
    return {
      name: "",
      category: "unstarted",
      color: "indigo",
      scopeType: "workspace",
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
  const scopeOptions = useMemo(() => {
    if (draft.scopeType === "space") return spaces.map((s) => ({ id: s.id, label: s.name }));
    if (draft.scopeType === "project") return projects.map((p) => ({ id: p.id, label: p.name }));
    return [];
  }, [draft.scopeType, projects, spaces]);

  const canSubmit =
    Boolean(draft.name.trim()) &&
    (draft.scopeType === "workspace" || Boolean(draft.scopeId.trim()));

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
              scopeOptions={scopeOptions}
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
  const [fallbackStateId, setFallbackStateId] = useState<string>("");

  useEffect(() => {
    setFallbackStateId("");
  }, [target]);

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
