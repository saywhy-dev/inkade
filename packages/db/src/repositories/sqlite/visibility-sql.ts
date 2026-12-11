import { eq, inArray, type SQL } from "drizzle-orm";
import type { AnySQLiteColumn } from "drizzle-orm/sqlite-core";
import { DOCUMENT_VISIBILITIES, type DocumentVisibility } from "@inkade/core";

export interface VisibilityClauseFilter {
  readonly visibility?: DocumentVisibility | undefined;
  readonly includeSystem?: boolean | undefined;
  readonly allowedVisibilities?: readonly DocumentVisibility[] | undefined;
}

const VALID_VISIBILITY_SET: ReadonlySet<string> = new Set(DOCUMENT_VISIBILITIES);

export function normalizeVisibility(raw: string | null | undefined): DocumentVisibility {
  return raw === "system_hidden" ? "system_hidden" : "user";
}

function resolveAllowedVisibilities(
  filter?: VisibilityClauseFilter,
): readonly DocumentVisibility[] | null {
  if (filter?.allowedVisibilities !== undefined) {
    const valid = filter.allowedVisibilities.filter((v): v is DocumentVisibility =>
      VALID_VISIBILITY_SET.has(v),
    );
    if (valid.length === 0) return null;
    if (filter.visibility) {
      return valid.includes(filter.visibility) ? [filter.visibility] : null;
    }
    return filter.includeSystem ? valid : valid.filter((v) => v === "user");
  }
  if (filter?.visibility) {
    return VALID_VISIBILITY_SET.has(filter.visibility) ? [filter.visibility] : null;
  }
  if (filter?.includeSystem) {
    return [...DOCUMENT_VISIBILITIES];
  }
  return ["user"];
}

/**
 * Translates document visibility filtering into a strict Drizzle predicate accepting only
 * `'user' | 'system_hidden'`. Returns `null` when allowed visibilities resolve to an empty set.
 */
export function buildVisibilityClause(
  visibilityCol: AnySQLiteColumn,
  filter?: VisibilityClauseFilter,
): SQL | null {
  const allowed = resolveAllowedVisibilities(filter);
  if (!allowed || allowed.length === 0) return null;
  if (allowed.length === 1 && allowed[0]) {
    return eq(visibilityCol, allowed[0]);
  }
  return inArray(visibilityCol, [...allowed]);
}

/** Parameterized raw-SQL counterpart of `buildVisibilityClause`. */
export function buildSqlVisibilityPushdown(
  whereClauses: string[],
  params: Array<string | number>,
  visibilityCol: string,
  filter?: VisibilityClauseFilter,
): boolean {
  const allowed = resolveAllowedVisibilities(filter);
  if (!allowed || allowed.length === 0) return false;
  if (allowed.length === 1 && allowed[0]) {
    whereClauses.push(`${visibilityCol} = ?`);
    params.push(allowed[0]);
    return true;
  }
  whereClauses.push(`${visibilityCol} IN (${allowed.map(() => "?").join(", ")})`);
  params.push(...allowed);
  return true;
}
