import type { ProjectId, ProjectMilestoneRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeProjectMilestones, useLocalFirstProjectMutations } from "@inkade/sdk/react";
import { Button, Checkbox, cn, DatePicker, Input } from "@inkade/ui";
import { PlusIcon, TrashIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useState } from "react";
import { inkadeNotifier } from "../shell/notifier.ts";

export interface ProjectMilestonesSectionProps {
  readonly projectId: ProjectId;
  readonly readonly: boolean;
}

function MilestoneItemRow({
  milestone,
  readonly,
  pending,
  onToggle,
  onRemove,
}: {
  readonly milestone: ProjectMilestoneRecord;
  readonly readonly: boolean;
  readonly pending: boolean;
  readonly onToggle: (milestone: ProjectMilestoneRecord) => void;
  readonly onRemove: (milestone: ProjectMilestoneRecord) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const done = milestone.completedAt !== null;
  return (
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
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {milestone.targetDate ? (
          <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-muted-foreground">
            {milestone.targetDate}
          </span>
        ) : null}
        {!readonly ? (
          <Button
            aria-label={t("common.delete")}
            data-testid={`project-milestone-delete-${milestone.id}`}
            onClick={() => onRemove(milestone)}
            size="icon-xs"
            type="button"
            variant="ghost"
          >
            <TrashIcon className="size-3.5 text-muted-foreground hover:text-destructive" />
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export function ProjectMilestonesSection({
  projectId,
  readonly,
}: ProjectMilestonesSectionProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const milestonesQuery = useInkadeProjectMilestones(projectId);
  const projectMutations = useLocalFirstProjectMutations();
  const [newName, setNewName] = useState("");
  const [newTargetDate, setNewTargetDate] = useState("");

  const milestones = useMemo(
    () =>
      [...(milestonesQuery.data ?? [])].sort((a, b) =>
        a.sortOrder !== b.sortOrder ? a.sortOrder - b.sortOrder : a.createdAt.localeCompare(b.createdAt),
      ),
    [milestonesQuery.data],
  );

  const handleAdd = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed) return;
    try {
      await projectMutations.upsertMilestone.mutateAsync({
        projectId,
        input: { projectId, name: trimmed, targetDate: newTargetDate.trim() || null, sortOrder: milestones.length },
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

  const handleRemove = (milestone: ProjectMilestoneRecord): void => {
    void projectMutations.removeMilestone
      .mutateAsync({ projectId, milestoneId: milestone.id })
      .then(() => inkadeNotifier.success(t("projects.milestoneDeletedToast")))
      .catch((err) => inkadeNotifier.error(t("projects.milestoneActionFailed"), err));
  };

  return (
    <section className="flex flex-col gap-3 rounded-xl border border-border/70 bg-card p-4" data-testid="project-milestones-section">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-foreground">{t("projects.milestonesTitle")}</h2>
        <span className="font-mono text-xs text-muted-foreground tabular-nums">
          {milestones.filter((m) => m.completedAt !== null).length}/{milestones.length}
        </span>
      </div>
      {milestones.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border/70 px-3 py-4 text-center text-xs text-muted-foreground">
          {t("projects.milestonesEmpty")}
        </p>
      ) : (
        <div className="flex flex-col gap-1.5">
          {milestones.map((m) => (
            <MilestoneItemRow
              key={m.id}
              milestone={m}
              onRemove={handleRemove}
              onToggle={handleToggle}
              pending={projectMutations.upsertMilestone.isPending}
              readonly={readonly}
            />
          ))}
        </div>
      )}
      {!readonly ? (
        <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => void handleAdd(e)}>
          <Input aria-label={t("projects.milestoneAddPlaceholder")} className="min-w-44 flex-1" data-testid="project-milestone-input" onChange={(e) => setNewName(e.target.value)} placeholder={t("projects.milestoneAddPlaceholder")} size="sm" value={newName} />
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
