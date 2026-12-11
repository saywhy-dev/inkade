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
  normalizeTaskRules,
  parseTaskFilterUrlParam,
  serializeTaskFilterUrlParam,
  TASK_RULE_ENGINE,
  TASK_RULE_PRIORITY,
  TASK_RULE_SPACE,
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

export function buildTaskRulesUrlPatch(rules: readonly ActiveFilterRule[]): Partial<TasksViewUrlState> {
  const scalars = deriveTaskRuleScalars(rules);
  return {
    status: toUrlStatus(scalars.statusFilter),
    priority: scalars.priorityFilter ?? undefined,
    engine: scalars.sourceEngineFilter ?? undefined,
    space: scalars.spaceFilter ?? undefined,
    tag: scalars.tagFilter ? scalars.tagFilter : undefined,
    filter: serializeTaskFilterUrlParam(rules),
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
  readonly skipNextExternalChangeRef: { current: boolean };
  readonly setOverride: (next: readonly ActiveFilterRule[] | null) => void;
}): void {
  const {
    derivedKey,
    externalKey,
    override,
    pendingKeyRef,
    skipNextExternalChangeRef,
    setOverride,
  } = params;
  const prevExternalKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (override === null) {
      prevExternalKeyRef.current = externalKey;
      skipNextExternalChangeRef.current = false;
      return;
    }
    const changed = prevExternalKeyRef.current !== null && prevExternalKeyRef.current !== externalKey;
    prevExternalKeyRef.current = externalKey;
    if (derivedKey === externalKey) {
      pendingKeyRef.current = false;
      skipNextExternalChangeRef.current = false;
      return;
    }
    if (skipNextExternalChangeRef.current) return;
    if (pendingKeyRef.current && !changed) return;
    pendingKeyRef.current = false;
    setOverride(null);
  }, [derivedKey, externalKey, override, pendingKeyRef, setOverride, skipNextExternalChangeRef]);
}

function useSyncTaskRulesWithUrl(params: {
  readonly isUrlControlled: boolean;
  readonly urlState: TasksViewUrlState | undefined;
  readonly rules: readonly ActiveFilterRule[];
  readonly override: readonly ActiveFilterRule[] | null;
  readonly scalars: TaskRuleScalars;
  readonly onUrlStateChange: ((patch: Partial<TasksViewUrlState>) => void) | undefined;
  readonly pendingKeyRef: { current: boolean };
  readonly skipNextExternalChangeRef: { current: boolean };
  readonly setOverride: (next: readonly ActiveFilterRule[] | null) => void;
}): void {
  const {
    isUrlControlled,
    onUrlStateChange,
    override,
    pendingKeyRef,
    rules,
    scalars,
    setOverride,
    skipNextExternalChangeRef,
    urlState,
  } = params;
  const prevUrlFilterRef = useRef<string | undefined>(urlState?.filter);

  useEffect(() => {
    if (!isUrlControlled) return;
    if (urlState?.filter === prevUrlFilterRef.current) return;
    prevUrlFilterRef.current = urlState?.filter;
    const incoming = urlState?.filter ?? "";
    const currentEncoded = serializeTaskFilterUrlParam(rules) ?? "";
    if (incoming === currentEncoded) {
      pendingKeyRef.current = false;
      skipNextExternalChangeRef.current = false;
      return;
    }
    if (pendingKeyRef.current) return;
    const urlRules = parseTaskFilterUrlParam(urlState?.filter);
    setOverride(urlRules.length > 0 ? urlRules : null);
    persistTaskRules(urlRules);
  }, [isUrlControlled, pendingKeyRef, rules, setOverride, skipNextExternalChangeRef, urlState?.filter]);

  const urlRuleFilter = urlState?.filter ?? "";
  const derivedFilterParam = serializeTaskFilterUrlParam(rules) ?? "";
  const urlScalarKey = isUrlControlled
    ? `${fromUrlStatus(urlState?.status)}|${urlState?.priority ?? ""}|${
        urlState?.engine ?? ""
      }|${urlState?.space ?? ""}|${urlState?.tag ?? ""}|${urlRuleFilter}`
    : "";
  const derivedUrlKey = `${scalars.statusFilter}|${scalars.priorityFilter ?? ""}|${
    scalars.sourceEngineFilter ?? ""
  }|${scalars.spaceFilter ?? ""}|${scalars.tagFilter}|${derivedFilterParam}`;
  useEffect(() => {
    if (!isUrlControlled || override === null) return;
    if (derivedUrlKey === urlScalarKey) return;
    onUrlStateChange?.(buildTaskRulesUrlPatch(rules));
  }, [derivedUrlKey, isUrlControlled, onUrlStateChange, override, rules, urlScalarKey]);
}

function useTaskRuleScalarSetters(params: {
  readonly rules: readonly ActiveFilterRule[];
  readonly scalars: TaskRuleScalars;
  readonly commit: (next: readonly ActiveFilterRule[]) => void;
  readonly scalarSetters: UseTaskFilterRulesOptions["scalarSetters"];
}) {
  const { commit, rules, scalars, scalarSetters } = params;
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
  return { setPriorityFilter, setSourceEngineFilter, setSpaceFilter, setTagFilter };
}

/**
 * Canonical Tasks filter-rule layer: multi-select (`is_any_of`) and exclusion (`is_not`) coexist
 * with the legacy scalar contract (server pushdown, saved views, URL params `?filter=`).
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
  const skipNextExternalChangeRef = useRef<boolean>(false);
  const [override, setOverride] = useState<readonly ActiveFilterRule[] | null>(() => {
    const urlRules = parseTaskFilterUrlParam(urlState?.filter);
    if (urlRules.length > 0) {
      persistTaskRules(urlRules);
      return urlRules;
    }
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
    skipNextExternalChangeRef.current = false;
    pendingKeyRef.current = false;
    setOverride(null);
    persistTaskRules([]);
  }, []);

  const applySavedRuleSet = useCallback(
    (next: readonly ActiveFilterRule[]) => {
      const normalized = normalizeTaskRules(next);
      skipNextExternalChangeRef.current = true;
      if (normalized.length === 0) {
        setOverride(null);
        persistTaskRules([]);
        pendingKeyRef.current = true;
        return;
      }
      commit(normalized);
    },
    [commit],
  );

  const setFilterRules = useCallback(
    (next: readonly ActiveFilterRule[]) => {
      const normalized = normalizeTaskRules(next);
      commit(normalized);
      if (isUrlControlled && onUrlStateChange) {
        onUrlStateChange(buildTaskRulesUrlPatch(normalized));
        return;
      }
      scalarSetters.setStatusFilter(deriveTaskRuleScalars(normalized).statusFilter);
    },
    [commit, isUrlControlled, onUrlStateChange, scalarSetters],
  );

  const ruleScalarSetters = useTaskRuleScalarSetters({ rules, scalars, commit, scalarSetters });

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
    skipNextExternalChangeRef,
    setOverride,
  });
  useSyncTaskRulesWithUrl({
    isUrlControlled,
    urlState,
    rules,
    override,
    scalars,
    onUrlStateChange,
    pendingKeyRef,
    skipNextExternalChangeRef,
    setOverride,
  });

  return {
    filterRules: rules,
    setFilterRules,
    applySavedRuleSet,
    resetTaskRules,
    scalars,
    ...ruleScalarSetters,
  };
}
