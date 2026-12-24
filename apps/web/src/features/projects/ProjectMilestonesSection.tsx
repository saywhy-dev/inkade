import { SAVED_VIEW_TASK_STATUS_FILTERS, type ProjectId, type ProjectMilestoneRecord, type TaskRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeProjectMilestones, useLocalFirstProjectMutations } from "@inkade/client-runtime";
import { Badge, Button, Checkbox, cn, ConfirmActionDialog, DatePicker, EmptyState, Input, Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "@inkade/ui";
import { FlagIcon, PlusIcon, TrashIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useRef, useState } from "react";
import { usePendingConfirm } from "../../lib/use-pending-confirm.ts";
import { inkadeNotifier } from "../shell/notifier.ts";

export interface ProjectMilestonesSectionProps {
  readonly projectId: ProjectId;
  readonly readonly: boolean;
  readonly tasks?: readonly TaskRecord[] | undefined;
}

type MilestoneFilter = "all" | "active" | "completed";

function computeMilestoneTaskStats(
  tasks: readonly TaskRecord[],
  milestoneId: ProjectMilestoneRecord["id"],
): { readonly total: number; readonly completed: number } {
  const scoped = tasks.filter((task) => task.milestoneId === milestoneId && task.trashedAt === null);
  return {
    total: scoped.length,
    completed: scoped.filter((task) => task.completedAt !== null || task.canceledAt !== null).length,
  };
}

function MilestoneItemRow({
  milestone,
  readonly,
  pending,
  taskStats,
  onToggle,
  onRemove,
}: {
  readonly milestone: ProjectMilestoneRecord;
  readonly readonly: boolean;
  readonly pending: boolean;
  readonly taskStats: { readonly total: number; readonly completed: number };
  readonly onToggle: (milestone: ProjectMilestoneRecord) => void;
  readonly onRemove: (milestone: ProjectMilestoneRecord) => Promise<unknown> | void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const deleteConfirm = usePendingConfirm<ProjectMilestoneRecord>(onRemove, {
    externalPending: pending,
  });
  const done = milestone.completedAt !== null;
  return (
    <>
    <div
      className="flex items-center justify-between gap-2 rounded-lg border border-border/50 bg-background/70 px-3 py-2 text-xs"
      data-testid={`project-milestone-${milestone.id}`}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <Checkbox
          aria-label={milestone.name}
          checked={done}
          disabled={readonly || pending}
          onCheckedChange={() => onToggle(milestone)}
        />
        <span className={cn("truncate font-medium", done && "text-muted-foreground line-through")}>
          {milestone.name}
        </span>
        {taskStats.total > 0 ? (
          <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums" data-testid={`project-milestone-task-stats-${milestone.id}`}>
            {t("projects.milestoneTaskProgress", { completed: taskStats.completed, total: taskStats.total })}
          </span>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {milestone.targetDate ? (
          <Badge className="font-mono tabular-nums text-muted-foreground" size="sm" variant="secondary">
            {milestone.targetDate}
          </Badge>
        ) : null}
        {!readonly ? (
          <Button
            aria-label={t("common.delete")}
            data-testid={`project-milestone-delete-${milestone.id}`}
            disabled={deleteConfirm.pending}
            onClick={() => deleteConfirm.requestOpen(milestone)}
            size="icon-xs"
            type="button"
            variant="ghost"
          >
            <TrashIcon className="size-3.5 text-muted-foreground hover:text-destructive-text" />
          </Button>
        ) : null}
      </div>
    </div>
    <ConfirmActionDialog
      confirmLabel={t("common.delete")}
      description={t("projects.milestoneDeleteConfirmDesc", { name: milestone.name })}
      destructive
      onConfirm={deleteConfirm.confirm}
      onOpenChange={deleteConfirm.handleOpenChange}
      open={deleteConfirm.open}
      pending={deleteConfirm.pending}
      testId={`project-milestone-delete-confirm-${milestone.id}`}
      title={t("projects.milestoneDeleteConfirmTitle")}
    />
    </>
  );
}

export function ProjectMilestonesSection({
  projectId,
  readonly,
  tasks = [],
}: ProjectMilestonesSectionProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const milestonesQuery = useInkadeProjectMilestones(projectId);
  const projectMutations = useLocalFirstProjectMutations();
  const [newName, setNewName] = useState("");
  const [newTargetDate, setNewTargetDate] = useState("");
  const [filter, setFilter] = useState<MilestoneFilter>("all");
  const newNameInputRef = useRef<HTMLInputElement | null>(null);

  const allMilestones = useMemo(
    () =>
      [...(milestonesQuery.data ?? [])].sort((a, b) =>
        a.sortOrder !== b.sortOrder ? a.sortOrder - b.sortOrder : a.createdAt.localeCompare(b.createdAt),
      ),
    [milestonesQuery.data],
  );
  const completedTotal = useMemo(
    () => allMilestones.filter((milestone) => milestone.completedAt !== null).length,
    [allMilestones],
  );
  const milestones = useMemo(() => {
    if (filter === "active") return allMilestones.filter((milestone) => milestone.completedAt === null);
    if (filter === SAVED_VIEW_TASK_STATUS_FILTERS.byKey.Completed) return allMilestones.filter((milestone) => milestone.completedAt !== null);
    return allMilestones;
  }, [allMilestones, filter]);

  const handleAdd = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed) return;
    try {
      await projectMutations.upsertMilestone.mutateAsync({
        projectId,
        input: { projectId, name: trimmed, targetDate: newTargetDate.trim() || null, sortOrder: allMilestones.length },
      });
      setNewName("");
      setNewTargetDate("");
      inkadeNotifier.success(t("projects.milestoneCreatedToast"));
    } catch (err) {
      inkadeNotifier.error(t("projects.milestoneActionFailed"), err);
    }
  };

  const handleToggle = (milestone: ProjectMilestoneRecord): void => {
    void projectMutations.upsertMilestone
      .mutateAsync({ projectId, milestoneId: milestone.id, input: { completed: milestone.completedAt === null } })
      .then(() => inkadeNotifier.success(t("projects.milestoneUpdatedToast")))
      .catch((err) => inkadeNotifier.error(t("projects.milestoneActionFailed"), err));
  };

  const handleRemove = async (milestone: ProjectMilestoneRecord): Promise<void> => {
    try {
      await projectMutations.removeMilestone.mutateAsync({ projectId, milestoneId: milestone.id });
      inkadeNotifier.success(t("projects.milestoneDeletedToast"));
    } catch (err) {
      inkadeNotifier.error(t("projects.milestoneActionFailed"), err);
      throw err;
    }
  };

  let milestonesBody: React.ReactElement;
  if (milestones.length > 0) {
    milestonesBody = (
      <div className="flex flex-col gap-1.5">
        {milestones.map((m) => (
          <MilestoneItemRow
            key={m.id}
            milestone={m}
            onRemove={handleRemove}
            onToggle={handleToggle}
            pending={projectMutations.upsertMilestone.isPending || projectMutations.removeMilestone.isPending}
            readonly={readonly}
            taskStats={computeMilestoneTaskStats(tasks, m.id)}
          />
        ))}
      </div>
    );
  } else if (allMilestones.length > 0 && filter !== "all") {
    milestonesBody = (
      <EmptyState
        actions={
          <Button
            data-testid="project-milestones-reset-filter"
            onClick={() => setFilter("all")}
            size="xs"
            type="button"
            variant="outline"
          >
            {t("inbox.showAllItems")}
          </Button>
        }
        className="rounded-lg px-3 py-5"
        density="compact"
        description={t("projects.milestoneFilterEmptyDesc")}
        icon={<FlagIcon />}
        surface="dashed"
        testId="project-milestones-filter-empty"
        title={t("projects.milestoneFilterEmptyTitle")}
      />
    );
  } else {
    milestonesBody = (
      <EmptyState
        actions={
          !readonly ? (
            <Button
              onClick={() => newNameInputRef.current?.focus()}
              size="xs"
              type="button"
              variant="outline"
            >
              <PlusIcon className="size-3.5" />
              <span>{t("projects.milestoneAddBtn")}</span>
            </Button>
          ) : null
        }
        className="rounded-lg px-3 py-5"
        density="compact"
        description={t("projects.milestonesEmpty")}
        icon={<FlagIcon />}
        surface="dashed"
        testId="project-milestones-empty"
        title={t("projects.milestonesEmptyTitle")}
      />
    );
  }

  return (
    <section className="flex flex-col gap-3" data-testid="project-milestones-section">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="text-sm font-semibold text-foreground">{t("projects.milestonesTitle")}</h2>
          <span className="font-mono text-xs text-muted-foreground tabular-nums" data-testid="project-milestones-progress-count">
            {completedTotal}/{allMilestones.length}
          </span>
        </div>
        <Select onValueChange={(next) => next && setFilter(next)} value={filter}>
          <SelectTrigger className="h-7 w-auto text-xs" data-testid="project-milestone-filter" size="sm">
            <SelectValue>{t(`projects.milestoneFilter.${filter}`)}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value="all">{t("projects.milestoneFilter.all")}</SelectItem>
            <SelectItem value="active">{t("projects.milestoneFilter.active")}</SelectItem>
            <SelectItem value="completed">{t("projects.milestoneFilter.completed")}</SelectItem>
          </SelectPopup>
        </Select>
      </div>
      {milestonesBody}
      {!readonly ? (
        <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => void handleAdd(e)}>
          <Input aria-label={t("projects.milestoneAddPlaceholder")} className="min-w-44 flex-1" data-testid="project-milestone-input" onChange={(e) => setNewName(e.target.value)} placeholder={t("projects.milestoneAddPlaceholder")} ref={newNameInputRef} size="sm" value={newName} />
          <DatePicker ariaLabel={t("projects.targetDateLabel")} className="w-36" onChange={setNewTargetDate} size="sm" testId="project-milestone-date" value={newTargetDate} />
          <Button data-testid="project-milestone-add-btn" disabled={!newName.trim()} loading={projectMutations.upsertMilestone.isPending} size="sm" type="submit" variant="secondary">
            <PlusIcon className="size-3.5" />
            <span>{t("projects.milestoneAddBtn")}</span>
          </Button>
        </form>
      ) : null}
    </section>
  );
}
