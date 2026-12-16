import type { EntityTypePattern } from "@inkade/core";
import type { EntityScopePushdownFilter } from "../scope-pushdown.ts";
import { buildSqlEntityScopePushdown } from "../scope-pushdown.ts";

/**
 * Shared polymorphic tag joins. `outline_nodes` has no trust tier of its own: it inherits
 * `outline_nodes.document_id -> documents.trust_tier`, matching `TRUST_TIER_ENTITY_TYPES`.
 */
export const TAG_COUNT_FROM_SQL = `
  FROM entity_tags et
  INNER JOIN objects er ON er.type_id = et.entity_type AND er.id = et.entity_id
  LEFT JOIN documents d ON et.entity_type = 'document' AND d.id = et.entity_id
  LEFT JOIN outline_nodes outline ON et.entity_type = 'outline_node' AND outline.id = et.entity_id
  LEFT JOIN documents outline_doc ON outline_doc.id = outline.document_id
  LEFT JOIN tasks t ON et.entity_type = 'task' AND t.id = et.entity_id
  LEFT JOIN entity_comments ec ON et.entity_type = 'entity_comment' AND ec.id = et.entity_id
`;

/** Resolves the effective trust tier for each trust-scoped polymorphic tag target. */
const CUSTOM_TYPE_PREDICATE = "(et.entity_type >= 'custom:' AND et.entity_type < 'custom;')";

const TAG_TRUST_TIER_CASE_SQL =
  `CASE WHEN ${CUSTOM_TYPE_PREDICATE} THEN er.trust_tier
        ELSE CASE et.entity_type
          WHEN 'document' THEN d.trust_tier
          WHEN 'outline_node' THEN outline_doc.trust_tier
          WHEN 'task' THEN t.trust_tier
          WHEN 'entity_comment' THEN ec.trust_tier
          ELSE NULL END END`;

/** Excludes system-hidden documents, hidden outline parents, and hidden `custom:*` objects. */
export const TAG_USER_VISIBILITY_SQL =
  `(d.id IS NULL OR d.visibility = 'user') AND (outline_doc.id IS NULL OR outline_doc.visibility = 'user')
   AND (NOT ${CUSTOM_TYPE_PREDICATE} OR er.visibility = 'user')`;

/** Scope columns shared by every raw-SQL `entity_tags` query. */
const TAG_SCOPE_COLUMNS = {
  workspaceIdExpr: "et.workspace_id",
  entityIdExpr: "et.entity_id",
  spaceIdCol: "et.space_id",
  entityTypeCol: "et.entity_type",
  trustTierCol: TAG_TRUST_TIER_CASE_SQL,
} as const;

/**
 * Applies the shared tag scope pushdown so `tag.repo.ts` and `entity-tag.repo.ts` cannot drift on
 * trust-tier resolution, allow-list intersections, space filters, or entity type matching.
 */
export function buildTagScopePushdown(
  whereClauses: string[],
  params: Array<string | number>,
  entityTypes: readonly EntityTypePattern[],
  filter: EntityScopePushdownFilter | undefined,
): boolean {
  return buildSqlEntityScopePushdown(whereClauses, params, entityTypes, filter, TAG_SCOPE_COLUMNS);
}
