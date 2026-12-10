import type { SavedViewId, SpaceId, TaskPriority, TaskSourceEngine } from "@inkade/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  readStorageString,
  removeStorageKey,
  writeStorageString,
} from "../../lib/storage.ts";
import {
  type ActiveFilterRule,
  parseFilterRules,
  serializeFilterRules,
} from "../shell/unified-filter-logic.ts";
import {
  buildTaskSeedRules,
  deriveTaskRuleScalars,
  TASK_RULE_ENGINE,
  TASK_RULE_PRIORITY,
  TASK_RULE_SPACE,
  TASK_RULE_STATUS,
  TASK_RULE_TAG,
  type TaskRuleScalars,
} from "./tasks-filter-rules.ts";
import type { TaskFilterState } from "./task-filters.ts";
import type { TaskStatusFilter, TasksViewUrlState } from "./types.ts";

const TASK_RULES_STORAGE_KEY = "inkade:tasks:filter-rules:v1";

function resolveSessionStorage(): Storage | undefined {
  return typeof window !== "undefined" ? window.sessionStorage : undefined;
}

function readPersistedTaskRules(): readonly ActiveFilterRule[] {
  return parseFilterRules(readStorageString(resolveSessionStorage(), TASK_RULES_STORAGE_KEY));
}

function persistTaskRules(rules: readonly ActiveFilterRule[]): void {
  const storage = resolveSessionStorage();
  if (!storage) return;
  if (rules.length === 0) {
    removeStorageKey(storage, TASK_RULES_STORAGE_KEY);
    return;
  }
  writeStorageString(storage, TASK_RULES_STORAGE_KEY, serializeFilterRules(rules));
}

function replaceRule(
  rules: readonly ActiveFilterRule[],
  dimensionId: string,
  value: string | null,
): readonly ActiveFilterRule[] {
  const without = rules.filter((rule) => rule.dimensionId !== dimensionId);
  return value ? [...without, { dimensionId, operator: "is", values: [value] }] : without;
}

/** `open` is the Tasks default status, so an explicit single `is open` rule is the same as no rule. */
function normalizeTaskRules(
  rules: readonly ActiveFilterRule[],
): readonly ActiveFilterRule[] {
  return rules.filter(
    (rule) =>
      !(
        rule.dimensionId === TASK_RULE_STATUS &&
        rule.operator === "is" &&
        rule.values.length === 1 &&
        rule.values[0] === "open"
      ),
  );
}

/** URL spelling is the persisted one (`done`), while the rule layer uses `completed`. */
function toUrlStatus(status: TaskStatusFilter): TasksViewUrlState["status"] {
  if (status === "completed") return "done";
  if (status === "all") return "all";
  return undefined;
}

function fromUrlStatus(status: TasksViewUrlState["status"]): TaskStatusFilter {
  if (status === "done") return "completed";
  if (status === "all") return "all";
  return "open";
}

function buildUrlPatch(rules: readonly ActiveFilterRule[]): Partial<TasksViewUrlState> {
  const scalars = deriveTaskRuleScalars(rules);
  return {
    status: toUrlStatus(scalars.statusFilter),
    priority: scalars.priorityFilter ?? undefined,
    engine: scalars.sourceEngineFilter ?? undefined,
    space: scalars.spaceFilter ?? undefined,
    tag: scalars.tagFilter ? scalars.tagFilter : undefined,
  };
}

export interface UseTaskFilterRulesOptions {
  readonly filterState: TaskFilterState;
  readonly activeSavedViewId: SavedViewId | null;
  readonly isUrlControlled: boolean;
  readonly urlState?: TasksViewUrlState | undefined;
  readonly onUrlStateChange?: ((patch: Partial<TasksViewUrlState>) => void) | undefined;
  readonly scalarSetters: {
    readonly setStatusFilter: (next: TaskStatusFilter) => void;
    readonly setPriorityFilter: (next: TaskPriority | null) => void;
    readonly setSourceEngineFilter: (next: TaskSourceEngine | null) => void;
    readonly setSpaceFilter: (next: SpaceId | null) => void;
    readonly setTagFilter: (updater: string | ((prev: string) => string)) => void;
  };
}

/**
 * Adopts genuine external changes (deep links, sidebar nav, saved-view apply) instead of letting a
 * stale session rule set mask them — but never undoes a local change while the router catches up.
 */
function useAdoptExternalTaskRules(params: {
  readonly override: readonly ActiveFilterRule[] | null;
  readonly externalKey: string;
  readonly derivedKey: string;
  readonly pendingKeyRef: { current: boolean };
  readonly setOverride: (next: readonly ActiveFilterRule[] | null) => void;
}): void {
  const { derivedKey, externalKey, override, pendingKeyRef, setOverride } = params;
  const prevExternalKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (override === null) return;
    const changed = prevExternalKeyRef.current !== null && prevExternalKeyRef.current !== externalKey;
    prevExternalKeyRef.current = externalKey;
    if (derivedKey === externalKey) {
      pendingKeyRef.current = false;
      return;
    }
    if (pendingKeyRef.current && !changed) return;
    pendingKeyRef.current = false;
    setOverride(null);
  }, [derivedKey, externalKey, override, pendingKeyRef, setOverride]);
}

/**
 * Canonical Tasks filter-rule layer: multi-select (`is_any_of`) and exclusion (`is_not`) coexist
 * with the legacy scalar contract (server pushdown, saved views, URL params). Scalars keep working
 * for single selections; richer rules are enforced client-side and restored from the session.
 */
export function useTaskFilterRules({
  filterState,
  activeSavedViewId,
  isUrlControlled,
  urlState,
  onUrlStateChange,
  scalarSetters,
}: UseTaskFilterRulesOptions) {
  const seedRules = useMemo(() => buildTaskSeedRules(filterState), [filterState]);
  const pendingKeyRef = useRef<boolean>(false);
  const [override, setOverride] = useState<readonly ActiveFilterRule[] | null>(() => {
    const persisted = readPersistedTaskRules();
    return persisted.length > 0 ? persisted : null;
  });
  const rules = override ?? seedRules;
  const scalars: TaskRuleScalars = useMemo(() => deriveTaskRuleScalars(rules), [rules]);

  const commit = useCallback((next: readonly ActiveFilterRule[]) => {
    setOverride(next);
    persistTaskRules(next);
    pendingKeyRef.current = true;
  }, []);

  const resetTaskRules = useCallback(() => {
    setOverride(null);
    persistTaskRules([]);
  }, []);

  const setFilterRules = useCallback(
    (next: readonly ActiveFilterRule[]) => {
      const normalized = normalizeTaskRules(next);
      commit(normalized);
      const nextScalars = deriveTaskRuleScalars(normalized);
      scalarSetters.setStatusFilter(nextScalars.statusFilter);
      onUrlStateChange?.(buildUrlPatch(normalized));
    },
    [commit, onUrlStateChange, scalarSetters],
  );

  const setPriorityFilter = useCallback(
    (next: TaskPriority | null) => {
      scalarSetters.setPriorityFilter(next);
      commit(replaceRule(rules, TASK_RULE_PRIORITY, next));
    },
    [commit, rules, scalarSetters],
  );
  const setSourceEngineFilter = useCallback(
    (next: TaskSourceEngine | null) => {
      scalarSetters.setSourceEngineFilter(next);
      commit(replaceRule(rules, TASK_RULE_ENGINE, next));
    },
    [commit, rules, scalarSetters],
  );
  const setSpaceFilter = useCallback(
    (next: SpaceId | null) => {
      scalarSetters.setSpaceFilter(next);
      commit(replaceRule(rules, TASK_RULE_SPACE, next));
    },
    [commit, rules, scalarSetters],
  );
  const setTagFilter = useCallback(
    (updater: string | ((prev: string) => string)) => {
      const current = scalars.tagFilter;
      const resolved = typeof updater === "function" ? updater(current) : updater;
      const nextTag = resolved.trim().length > 0 ? resolved.trim().replace(/^#/u, "") : null;
      scalarSetters.setTagFilter(resolved);
      commit(replaceRule(rules, TASK_RULE_TAG, nextTag));
    },
    [commit, rules, scalarSetters, scalars.tagFilter],
  );

  // Adopt genuine external changes (deep links, sidebar nav, saved-view apply) instead of letting a
  // stale session rule set mask them — but never undo a local change while the router catches up.
  const externalKey = `${activeSavedViewId ?? ""}|${filterState.status}|${
    filterState.priority ?? ""
  }|${filterState.sourceEngine ?? ""}|${filterState.spaceId ?? ""}|${
    filterState.tag ?? ""
  }|${filterState.query}`;
  const derivedKey = `${activeSavedViewId ?? ""}|${scalars.statusFilter}|${
    scalars.priorityFilter ?? ""
  }|${scalars.sourceEngineFilter ?? ""}|${scalars.spaceFilter ?? ""}|${
    scalars.tagFilter
  }|${filterState.query}`;
  useAdoptExternalTaskRules({
    override,
    externalKey,
    derivedKey,
    pendingKeyRef,
    setOverride,
  });

  // Keep the URL truthful when the browser lands on a multi/exclude rule set restored from session.
  const urlScalarKey = isUrlControlled
    ? `${fromUrlStatus(urlState?.status)}|${urlState?.priority ?? ""}|${
        urlState?.engine ?? ""
      }|${urlState?.space ?? ""}|${urlState?.tag ?? ""}`
    : "";
  const derivedUrlKey = `${scalars.statusFilter}|${scalars.priorityFilter ?? ""}|${
    scalars.sourceEngineFilter ?? ""
  }|${scalars.spaceFilter ?? ""}|${scalars.tagFilter}`;
  useEffect(() => {
    if (!isUrlControlled || override === null) return;
    if (derivedUrlKey === urlScalarKey) return;
    onUrlStateChange?.(buildUrlPatch(rules));
  }, [derivedUrlKey, isUrlControlled, onUrlStateChange, override, rules, urlScalarKey]);

  return {
    filterRules: rules,
    setFilterRules,
    resetTaskRules,
    scalars,
    setPriorityFilter,
    setSourceEngineFilter,
    setSpaceFilter,
    setTagFilter,
  };
}
