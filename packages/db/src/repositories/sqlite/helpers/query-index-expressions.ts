import { sql, type SQL } from "drizzle-orm";

/** Canonical SQL expression text indexed by `idx_entity_tags_ws_lower` and `idx_workspace_tags_ws_lower`. */
export const LOWER_TAG_KEY_EXPR = "LOWER(tag_key)" as const;

/** Canonical SQL expression text indexed by `idx_epi_ws_lower_text`. */
export const LOWER_VALUE_TEXT_EXPR = "LOWER(value_text)" as const;

const SAFE_SQL_ALIAS_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

function assertSafeSqlAlias(alias: string): string {
  if (!SAFE_SQL_ALIAS_RE.test(alias)) {
    throw new Error(`Invalid SQL table alias: "${alias}"`);
  }
  return alias;
}

/** Returns `LOWER(tag_key)` or `LOWER(<alias>.tag_key)` matching the expression index definition. */
export function lowerTagKeyExpr(alias?: string): string {
  if (alias === undefined) return LOWER_TAG_KEY_EXPR;
  const safeAlias = assertSafeSqlAlias(alias);
  return `LOWER(${safeAlias}.tag_key)`;
}

/** Returns `LOWER(value_text)` or `LOWER(<alias>.value_text)` matching the expression index definition. */
export function lowerValueTextExpr(alias?: string): string {
  if (alias === undefined) return LOWER_VALUE_TEXT_EXPR;
  const safeAlias = assertSafeSqlAlias(alias);
  return `LOWER(${safeAlias}.value_text)`;
}

/** Returns a Drizzle raw SQL fragment bound to `lowerTagKeyExpr(alias)`. */
export function lowerTagKeySql(alias?: string): SQL {
  return sql.raw(lowerTagKeyExpr(alias));
}

/** Returns a Drizzle raw SQL fragment bound to `lowerValueTextExpr(alias)`. */
export function lowerValueTextSql(alias?: string): SQL {
  return sql.raw(lowerValueTextExpr(alias));
}
