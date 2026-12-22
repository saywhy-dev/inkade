import type { WorkflowStateId, WorkflowStateRecord } from "@inkade/core";
import { getWorkflowStateCategoryStyle } from "../../shared/task-presenters.ts";

export interface WorkflowStatusOptionDescriptor {
  readonly id: WorkflowStateId;
  readonly name: string;
  readonly dotClass: string;
  readonly category: WorkflowStateRecord["category"];
}

/**
 * Single presenter mapping for task `WorkflowStateRecord` options across selects, menus,
 * and filters. Intentionally kept strictly separate from `DocumentStatusPicker` so document
 * statuses and task workflow states never mix.
 */
export function buildWorkflowStatusOptions(
  workflowStates: readonly WorkflowStateRecord[],
): readonly WorkflowStatusOptionDescriptor[] {
  return workflowStates.map((wf) => ({
    id: wf.id,
    name: wf.name,
    dotClass: getWorkflowStateCategoryStyle(wf.category).dotClass,
    category: wf.category,
  }));
}
