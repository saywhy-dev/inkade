import type { ThreadConflictItem } from "@inkade/core";

export type ConflictScopeLabelKey =
  | "agentControl.conflictScopeDelegateRace"
  | "agentControl.conflictScopeNode"
  | "agentControl.conflictScopeSelection"
  | "agentControl.conflictScopeEntity"
  | "agentControl.conflictScopeDocument";

export const CONFLICT_SCOPE_LABEL_KEYS: Readonly<
  Record<ThreadConflictItem["scope"], ConflictScopeLabelKey>
> = {
  delegate_race: "agentControl.conflictScopeDelegateRace",
  node: "agentControl.conflictScopeNode",
  selection: "agentControl.conflictScopeSelection",
  entity: "agentControl.conflictScopeEntity",
  document: "agentControl.conflictScopeDocument",
};
