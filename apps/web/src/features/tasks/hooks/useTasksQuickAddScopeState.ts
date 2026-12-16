import type { ProjectId, SpaceId, WorkflowStateId } from "@inkade/core";
import { useState } from "react";

/**
 * Scope selections for the Tasks workspace inline composer. The composer owns the draft text,
 * notes, NLP tokens, and dismissal state; this hook only keeps the user's Space/Project/Status
 * scope so the next task inherits the same context.
 */
export function useTasksQuickAddScopeState() {
  const [quickAddSpaceId, setQuickAddSpaceId] = useState<SpaceId | null>(null);
  const [quickAddProjectId, setQuickAddProjectId] = useState<ProjectId | null>(null);
  const [quickAddStatusId, setQuickAddStatusId] = useState<WorkflowStateId | null>(null);

  return {
    quickAddSpaceId,
    setQuickAddSpaceId,
    quickAddProjectId,
    setQuickAddProjectId,
    quickAddStatusId,
    setQuickAddStatusId,
  };
}
