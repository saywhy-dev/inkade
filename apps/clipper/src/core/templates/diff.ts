import type { ClipperTemplate } from "@inkade/core";

export interface TemplateDiffEntry {
  readonly id: string;
  readonly name: string;
  readonly changedFields: readonly string[];
}

export interface TemplateDiffSummary {
  readonly added: readonly ClipperTemplate[];
  readonly modified: readonly TemplateDiffEntry[];
  readonly removed: readonly ClipperTemplate[];
  readonly unchangedCount: number;
  readonly hasChanges: boolean;
}

const COMPARED_FIELDS = [
  "name",
  "description",
  "enabled",
  "priority",
  "triggers",
  "behavior",
  "targetSpaceId",
  "mirrorImages",
  "saveHtmlSnapshot",
  "titleTemplate",
  "tagsTemplate",
  "contentTemplate",
  "properties",
  "appendToDaily",
  "dailyLineTemplate",
] as const satisfies readonly (keyof ClipperTemplate)[];

function normalizeFieldValue(value: unknown): string {
  return JSON.stringify(value ?? null);
}

/**
 * Computes a deterministic structural diff between `current` and `next` template lists.
 * Used before Import (merge/replace), Reset built-ins, and Cloud Push/Pull so no overwrite
 * happens without a clear preview and explicit user confirmation.
 */
export function computeTemplateDiff(
  current: readonly ClipperTemplate[],
  next: readonly ClipperTemplate[],
): TemplateDiffSummary {
  const currentById = new Map(current.map((tpl) => [tpl.id, tpl]));
  const nextById = new Map(next.map((tpl) => [tpl.id, tpl]));

  const added: ClipperTemplate[] = [];
  const modified: TemplateDiffEntry[] = [];
  const removed: ClipperTemplate[] = [];
  let unchangedCount = 0;

  for (const tpl of next) {
    const prev = currentById.get(tpl.id);
    if (!prev) {
      added.push(tpl);
      continue;
    }
    const changedFields = COMPARED_FIELDS.filter(
      (field) => normalizeFieldValue(prev[field]) !== normalizeFieldValue(tpl[field]),
    );
    if (changedFields.length > 0) {
      modified.push({
        id: tpl.id,
        name: tpl.name,
        changedFields,
      });
    } else {
      unchangedCount += 1;
    }
  }

  for (const tpl of current) {
    if (!nextById.has(tpl.id)) {
      removed.push(tpl);
    }
  }

  return {
    added,
    modified,
    removed,
    unchangedCount,
    hasChanges: added.length > 0 || modified.length > 0 || removed.length > 0,
  };
}

/** Merges `incoming` templates into `current` by ID (replacing matching IDs, keeping others). */
export function mergeTemplateLists(
  current: readonly ClipperTemplate[],
  incoming: readonly ClipperTemplate[],
): ClipperTemplate[] {
  const byId = new Map(current.map((tpl) => [tpl.id, tpl]));
  for (const tpl of incoming) {
    byId.set(tpl.id, tpl);
  }
  return Array.from(byId.values());
}
