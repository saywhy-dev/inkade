import type { ThreadConflictItem } from "@inkade/core";

export type ConflictScopeLabelKey =
  | "agentControl.conflictScopeNode"
  | "agentControl.conflictScopeSelection"
  | "agentControl.conflictScopeDocument";

export const CONFLICT_SCOPE_LABEL_KEYS: Readonly<
  Record<ThreadConflictItem["scope"], ConflictScopeLabelKey>
> = {
  node: "agentControl.conflictScopeNode",
  selection: "agentControl.conflictScopeSelection",
  document: "agentControl.conflictScopeDocument",
};
