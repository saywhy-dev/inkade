import { assertNever, defineLiteralSubset } from "./domain-literals.ts";
import { InkadeError } from "./errors.ts";
import type { SpaceId } from "./ids.ts";
import { normalizeTagKey } from "./normalizers-pure.ts";
import { CUSTOM_ENTITY_TYPE_RE } from "./open-objects/custom-entity-type-pure.ts";
import {
  CORE_ENTITY_TYPES,
  TOKEN_PERMISSIONS,
  TOKEN_SCOPE_FIELDS,
  entityTypePatternSchema,
  tokenScopeSchema,
  type ContentTrustTier,
  type EntityTypePattern,
  type ExecutionMode,
  type ScopeAction,
  type ScopeDecision,
  type ScopeEffectiveSummary,
  SCOPE_GOVERNANCE_ENTITY_TYPES,
  type ScopeTarget,
  type ScopeTargetEntityType,
  type Space,
  type TokenPermission,
  type TokenScope,
  type TokenScopeField,
  type WorkspaceRole,
} from "./types/index.ts";
import { AUDIT_PRINCIPAL_KINDS, type AuditPrincipalKind } from "./types/common-pure.ts";
import { EXECUTION_MODES, SCOPE_ACTIONS } from "./types/common.ts";
import { WORKSPACE_ROLES } from "./types/workspace-saas.ts";
import { PERMISSION_RANK } from "./scope-primitives-pure.ts";

export { PERMISSION_RANK };

/**
 * Exhaustive compile-time guard ensuring every field of `TokenScope` is registered and handled
 * in both `evaluateScopeAccess` and `intersectTokenScopes`.
 */
export const SCOPE_FIELDS = {
  permission: true,
  spaceIds: true,
  includeDescendants: true,
  tagAllowlist: true,
  allowedEntityTypes: true,
  allowedTrustTiers: true,
  denyHardDelete: true,
  allowGovernanceMutation: true,
} as const satisfies Record<(typeof TOKEN_SCOPE_FIELDS)[number], true>;

// Mutual key check: rejects any divergence between TOKEN_SCOPE_FIELDS and keyof TokenScope.
type _AssertScopeFieldsExact = Exclude<keyof TokenScope, TokenScopeField> extends never
  ? Exclude<TokenScopeField, keyof TokenScope> extends never
    ? true
    : never
  : never;
const _SCOPE_FIELDS_EXACT: _AssertScopeFieldsExact = true;
void _SCOPE_FIELDS_EXACT;

const CORE_ENTITY_TYPE_SET: ReadonlySet<string> = new Set<string>(CORE_ENTITY_TYPES.values);
const SCOPE_GOVERNANCE_ENTITY_TYPE_SET: ReadonlySet<string> = new Set<string>(
  SCOPE_GOVERNANCE_ENTITY_TYPES,
);

export const GOVERNANCE_MUTATION_ENTITY_TYPES: ReadonlySet<ScopeTargetEntityType> =
  new Set<ScopeTargetEntityType>(["workspace", ...SCOPE_GOVERNANCE_ENTITY_TYPES]);

function isValidConcreteEntityType(value: string): boolean {
  return (
    CORE_ENTITY_TYPE_SET.has(value) ||
    CUSTOM_ENTITY_TYPE_RE.test(value) ||
    SCOPE_GOVERNANCE_ENTITY_TYPE_SET.has(value)
  );
}

/**
 * Evaluates whether a concrete entity type (`"document"`, `"task"`, `"custom:invoice"`, etc.)
 * satisfies a single `EntityTypePattern` (`"*"`, `"custom:*"`, exact core type, or `"custom:<slug>"`).
 * Fails closed on unrecognized or malformed entity type / pattern strings.
 */
export function matchesEntityTypePattern(
  entityType: string,
  pattern: EntityTypePattern,
): boolean {
  if (!isValidConcreteEntityType(entityType)) {
    return false;
  }
  if (!entityTypePatternSchema.safeParse(pattern).success) {
    return false;
  }
  if (pattern === "*") {
    return true;
  }
  if (pattern === "custom:*") {
    return CUSTOM_ENTITY_TYPE_RE.test(entityType);
  }
  return entityType === pattern;
}

function intersectPatternPair(
  a: EntityTypePattern,
  b: EntityTypePattern,
): EntityTypePattern | null {
  if (a === "*") return b;
  if (b === "*") return a;
  if (a === b) return a;
  if (a === "custom:*" && CUSTOM_ENTITY_TYPE_RE.test(b)) return b;
  if (b === "custom:*" && CUSTOM_ENTITY_TYPE_RE.test(a)) return a;
  return null;
}

export function canonicalizeEntityTypePatterns(
  patterns: readonly EntityTypePattern[],
): EntityTypePattern[] {
  const valid = new Set<EntityTypePattern>();
  for (const pattern of patterns) {
    if (entityTypePatternSchema.safeParse(pattern).success) {
      valid.add(pattern);
    }
  }
  if (valid.has("*")) {
    return ["*"];
  }
  const hasCustomWildcard = valid.has("custom:*");
  const normalized: EntityTypePattern[] = [];
  for (const pattern of valid) {
    if (hasCustomWildcard && pattern !== "custom:*" && pattern.startsWith("custom:")) {
      continue;
    }
    normalized.push(pattern);
  }
  return normalized.sort();
}

/**
 * Computes the canonical intersection of two `EntityTypePattern` lists, supporting wildcards
 * (`"*" ∩ X = X`, `"custom:*" ∩ "custom:invoice" = ["custom:invoice"]`, `"custom:*" ∩ "task" = []`).
 * An empty result array represents strict deny-all.
 */
export function intersectEntityTypePatterns(
  a: readonly EntityTypePattern[],
  b: readonly EntityTypePattern[],
): EntityTypePattern[] {
  if (a.length === 0 || b.length === 0) {
    return [];
  }
  const combined: EntityTypePattern[] = [];
  for (const pa of a) {
    if (!entityTypePatternSchema.safeParse(pa).success) continue;
    for (const pb of b) {
      if (!entityTypePatternSchema.safeParse(pb).success) continue;
      const match = intersectPatternPair(pa, pb);
      if (match !== null) {
        combined.push(match);
      }
    }
  }
  return canonicalizeEntityTypePatterns(combined);
}

/**
 * Fail-closed decoder for persisted or deserialized `TokenScope` payloads.
 * Rejects non-objects, unknown properties (including retired legacy keys), and invalid patterns.
 */
export function assertScopeDecoded(raw: unknown): TokenScope {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new InkadeError("VALIDATION_ERROR", "Decoded scope must be a plain object");
  }
  const parsed = tokenScopeSchema.strict().safeParse(raw);
  if (!parsed.success) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Invalid token scope payload: ${parsed.error.issues[0]?.message ?? "validation failed"}`,
    );
  }
  return parsed.data;
}

export interface QuietGovernanceSummary {
  readonly mode: ExecutionMode;
  readonly allowedActions: readonly string[];
  readonly blockedActions: readonly string[];
  readonly rollbackGuaranteed: boolean;
}

export const ADMIN_USER_SCOPE: TokenScope = {
  permission: TOKEN_PERMISSIONS.byKey.Admin,
  spaceIds: "*",
  includeDescendants: true,
  denyHardDelete: false,
  allowGovernanceMutation: true,
};

export const WORKSPACE_ROLE_RANK: Readonly<Record<WorkspaceRole, number>> = {
  viewer: 1,
  editor: 2,
  admin: 3,
  owner: 4,
};

const EDITOR_WORKSPACE_SCOPE: TokenScope = {
  permission: TOKEN_PERMISSIONS.byKey.Write,
  spaceIds: "*",
  includeDescendants: true,
  denyHardDelete: true,
  allowGovernanceMutation: false,
};

const VIEWER_WORKSPACE_SCOPE: TokenScope = {
  permission: TOKEN_PERMISSIONS.byKey.Read,
  spaceIds: "*",
  includeDescendants: true,
  denyHardDelete: true,
  allowGovernanceMutation: false,
};

/**
 * Maps a tenant workspace membership role onto its effective server-enforced TokenScope.
 */
export function resolveScopeForWorkspaceRole(role: WorkspaceRole): TokenScope {
  switch (role) {
    case WORKSPACE_ROLES.byKey.Owner:
    case WORKSPACE_ROLES.byKey.Admin:
      return ADMIN_USER_SCOPE;
    case WORKSPACE_ROLES.byKey.Editor:
      return EDITOR_WORKSPACE_SCOPE;
    case WORKSPACE_ROLES.byKey.Viewer:
      return VIEWER_WORKSPACE_SCOPE;
    default:
      return assertNever(role, "WorkspaceRole");
  }
}

/**
 * Enforces a minimum workspace role threshold, throwing `403 FORBIDDEN` when insufficient.
 */
export function assertWorkspaceRole(
  role: WorkspaceRole,
  minRole: WorkspaceRole,
  action: string,
): void {
  if (WORKSPACE_ROLE_RANK[role] < WORKSPACE_ROLE_RANK[minRole]) {
    throw new InkadeError(
      "FORBIDDEN",
      `Workspace role "${role}" cannot perform "${action}" (requires "${minRole}" or higher)`,
    );
  }
}

const ACTION_REQUIRED_RANK: Readonly<Record<ScopeAction, number>> = {
  read: 1,
  append: 2,
  write: 3,
  soft_delete: 3,
  hard_delete: 4,
  admin: 4,
};

/**
 * Resolve every Space ID reachable under `scope`, respecting descendant inheritance.
 */
export function resolveAllowedSpaceIds(
  scope: TokenScope,
  allSpaces: readonly Pick<Space, "id" | "parentId">[],
): ReadonlySet<SpaceId> | "*" {
  if (scope.spaceIds === "*") {
    return "*";
  }

  const allowed = new Set<SpaceId>(scope.spaceIds);
  if (!scope.includeDescendants || allowed.size === 0) {
    return allowed;
  }

  const childrenByParent = new Map<SpaceId, SpaceId[]>();
  for (const space of allSpaces) {
    if (space.parentId === null) continue;
    const list = childrenByParent.get(space.parentId);
    if (list) {
      list.push(space.id);
    } else {
      childrenByParent.set(space.parentId, [space.id]);
    }
  }

  const queue = [...allowed];
  while (queue.length > 0) {
    const current = queue.pop();
    if (!current) continue;
    const children = childrenByParent.get(current);
    if (!children) continue;
    for (const childId of children) {
      if (!allowed.has(childId)) {
        allowed.add(childId);
        queue.push(childId);
      }
    }
  }

  return allowed;
}

function resolveTargetEntityTypeString(target: ScopeTarget): string {
  return target.entitySubtype ? target.entitySubtype : target.entityType;
}

function checkScopeSpaceIds(
  scope: TokenScope,
  target: ScopeTarget,
): ScopeDecision | null {
  if (scope.spaceIds === "*") return null;
  if (target.spaceId === null) {
    return { allowed: false, reason: 'space "null" is outside token whitelist' };
  }
  if (scope.includeDescendants) return null;
  if (!scope.spaceIds.includes(target.spaceId)) {
    return {
      allowed: false,
      reason: `space "${target.spaceId}" is outside token whitelist`,
    };
  }
  return null;
}

function checkScopeDescendants(
  scope: TokenScope,
  target: ScopeTarget,
  allSpaces: readonly Pick<Space, "id" | "parentId">[],
): ScopeDecision | null {
  if (scope.spaceIds === "*" || !scope.includeDescendants) return null;
  const allowedSpaces = resolveAllowedSpaceIds(scope, allSpaces);
  if (allowedSpaces !== "*" && (target.spaceId === null || !allowedSpaces.has(target.spaceId))) {
    return {
      allowed: false,
      reason: `space "${target.spaceId}" is outside token whitelist`,
    };
  }
  return null;
}

function checkScopeTagAllowlist(
  scope: TokenScope,
  target: ScopeTarget,
): ScopeDecision | null {
  if (target.entityType === CORE_ENTITY_TYPES.byKey.Space || scope.tagAllowlist === undefined) return null;
  const allowedTags = new Set(
    scope.tagAllowlist.map(normalizeTagKey).filter((tag) => tag.length > 0),
  );
  if (allowedTags.size === 0) {
    return {
      allowed: false,
      reason: "entity tags do not match empty token tag allowlist",
    };
  }
  const targetTags = target.tags ?? [];
  const hasMatch =
    targetTags.length > 0 &&
    targetTags.some((tag) => allowedTags.has(normalizeTagKey(tag)));
  if (!hasMatch) {
    return {
      allowed: false,
      reason: "entity tags do not match token tag allowlist",
    };
  }
  return null;
}

/** Entity classes whose content carries a trust tier and must be trust-filtered. */
export const TRUST_TIER_ENTITY_TYPES: ReadonlySet<string> = /*#__PURE__*/ defineLiteralSubset(
  CORE_ENTITY_TYPES,
  ["document", "outline_node", "task", "entity_comment"],
).set;

export function isTrustTierScopedEntityType(entityType: string): boolean {
  return TRUST_TIER_ENTITY_TYPES.has(entityType) || CUSTOM_ENTITY_TYPE_RE.test(entityType);
}

function checkScopeAllowedTrustTiers(
  scope: TokenScope,
  target: ScopeTarget,
  entityType: string,
): ScopeDecision | null {
  const allowlist = scope.allowedTrustTiers;
  if (allowlist === undefined) return null;
  if (allowlist.length === 0) {
    return { allowed: false, reason: "empty token trust-tier allowlist denies all trust-scoped entities" };
  }
  if (!isTrustTierScopedEntityType(entityType)) return null;
  if (target.trustTier === undefined || !allowlist.includes(target.trustTier)) {
    return {
      allowed: false,
      reason: `trust tier "${target.trustTier ?? "unknown"}" is not permitted by token`,
    };
  }
  return null;
}

/**
 * Pure server-side scope evaluator shared by REST API, /mcp, FTS5 search, SSE, and ADE adapters.
 */
export function evaluateScopeAccess(
  scope: TokenScope,
  action: ScopeAction,
  target: ScopeTarget,
  allSpaces: readonly Pick<Space, "id" | "parentId">[],
): ScopeDecision {
  const effectiveEntityType = resolveTargetEntityTypeString(target);
  const fieldChecks = {
    // Fail closed on a missing/unknown denyHardDelete flag: only an explicit `false` permits it.
    denyHardDelete: () =>
      action === SCOPE_ACTIONS.byKey.HardDelete && scope.denyHardDelete !== false
        ? { allowed: false, reason: "hard_delete is blocked by token policy" }
        : null,
    permission: () => {
      const rank = (PERMISSION_RANK as Readonly<Record<string, number | undefined>>)[
        scope.permission
      ];
      const requiredRank = (ACTION_REQUIRED_RANK as Readonly<Record<string, number | undefined>>)[
        action
      ];
      return rank === undefined || requiredRank === undefined || rank < requiredRank
        ? {
            allowed: false,
            reason: `token permission "${scope.permission}" cannot perform "${action}"`,
          }
        : null;
    },
    allowGovernanceMutation: () =>
      GOVERNANCE_MUTATION_ENTITY_TYPES.has(target.entityType) &&
      action !== SCOPE_ACTIONS.byKey.Read &&
      scope.allowGovernanceMutation !== true
        ? {
            allowed: false,
            reason: `governance mutation on "${target.entityType}" requires allowGovernanceMutation`,
          }
        : null,
    spaceIds: () => checkScopeSpaceIds(scope, target),
    includeDescendants: () => checkScopeDescendants(scope, target, allSpaces),
    allowedEntityTypes: () => {
      if (scope.allowedEntityTypes === undefined) return null;
      const permitted = scope.allowedEntityTypes.some((pattern) =>
        matchesEntityTypePattern(effectiveEntityType, pattern),
      );
      return permitted
        ? null
        : {
            allowed: false,
            reason: `entity type "${effectiveEntityType}" is not permitted by token`,
          };
    },
    tagAllowlist: () => checkScopeTagAllowlist(scope, target),
    allowedTrustTiers: () => checkScopeAllowedTrustTiers(scope, target, effectiveEntityType),
  } satisfies Record<TokenScopeField, () => ScopeDecision | null>;

  for (const field of TOKEN_SCOPE_FIELDS) {
    const decision = fieldChecks[field]();
    if (decision) {
      return decision;
    }
  }

  return { allowed: true };
}

export function summarizeEffectiveScope(
  scope: TokenScope,
  allSpaces: readonly Pick<Space, "id" | "parentId">[],
): ScopeEffectiveSummary {
  const resolved = resolveAllowedSpaceIds(scope, allSpaces);
  return {
    permission: scope.permission,
    allowedSpaceIds: resolved === "*" ? "*" : [...resolved],
    includeDescendants: scope.includeDescendants,
    tagAllowlist: scope.tagAllowlist ? [...scope.tagAllowlist] : null,
    allowedEntityTypes: scope.allowedEntityTypes ? [...scope.allowedEntityTypes] : null,
    allowedTrustTiers: scope.allowedTrustTiers ? [...scope.allowedTrustTiers] : null,
    denyHardDelete: scope.denyHardDelete,
    allowGovernanceMutation: scope.allowGovernanceMutation === true,
  };
}

/**
 * Enforces owner-only governance mutations: API tokens are rejected with 403 FORBIDDEN
 * unless `scope.allowGovernanceMutation` is explicitly `true`.
 */
export function assertGovernanceAllowed(
  principalKind: AuditPrincipalKind,
  scope: TokenScope,
  action: string,
): void {
  if (principalKind === AUDIT_PRINCIPAL_KINDS.byKey.Token && scope.allowGovernanceMutation !== true) {
    throw new InkadeError(
      "FORBIDDEN",
      `Governance mutation "${action}" is owner-only; API tokens require allowGovernanceMutation: true`,
    );
  }
}

const PERMISSION_BY_RANK: readonly TokenPermission[] = TOKEN_PERMISSIONS.values;

function intersectAllowedSpaceSets(
  base: TokenScope,
  overlay: TokenScope,
  allSpaces: readonly Pick<Space, "id" | "parentId">[],
): { readonly spaceIds: "*" | SpaceId[]; readonly includeDescendants: boolean } {
  const baseSpaces = resolveAllowedSpaceIds(base, allSpaces);
  const overlaySpaces = resolveAllowedSpaceIds(overlay, allSpaces);

  if (baseSpaces === "*") {
    if (overlaySpaces === "*") {
      return {
        spaceIds: "*",
        includeDescendants: base.includeDescendants && overlay.includeDescendants,
      };
    }
    return {
      spaceIds: [...overlaySpaces],
      includeDescendants: false,
    };
  }
  if (overlaySpaces === "*") {
    return {
      spaceIds: [...baseSpaces],
      includeDescendants: false,
    };
  }
  return {
    spaceIds: [...baseSpaces].filter((id) => overlaySpaces.has(id)),
    includeDescendants: false,
  };
}

function intersectTagAllowlist(
  baseTags: readonly string[] | undefined,
  overlayTags: readonly string[] | undefined,
): string[] | undefined {
  const normalize = (tags: readonly string[]): string[] => [
    ...new Set(tags.map(normalizeTagKey).filter((tag) => tag.length > 0)),
  ];
  if (baseTags !== undefined && overlayTags !== undefined) {
    const overlayTagSet = new Set(normalize(overlayTags));
    return normalize(baseTags).filter((t) => overlayTagSet.has(t));
  }
  if (baseTags !== undefined) {
    return normalize(baseTags);
  }
  if (overlayTags !== undefined) {
    return normalize(overlayTags);
  }
  return undefined;
}

function intersectOptionalTrustTiers(
  base: readonly ContentTrustTier[] | undefined,
  overlay: readonly ContentTrustTier[] | undefined,
): ContentTrustTier[] | undefined {
  if (base !== undefined && overlay !== undefined) {
    const overlaySet = new Set<ContentTrustTier>(overlay);
    return base.filter((tier) => overlaySet.has(tier));
  }
  return base ? [...base] : overlay ? [...overlay] : undefined;
}

function intersectOptionalEntityTypes(
  baseTypes: readonly EntityTypePattern[] | undefined,
  overlayTypes: readonly EntityTypePattern[] | undefined,
): EntityTypePattern[] | undefined {
  if (baseTypes !== undefined && overlayTypes !== undefined) {
    return intersectEntityTypePatterns(baseTypes, overlayTypes);
  }
  if (baseTypes !== undefined) {
    return canonicalizeEntityTypePatterns(baseTypes);
  }
  if (overlayTypes !== undefined) {
    return canonicalizeEntityTypePatterns(overlayTypes);
  }
  return undefined;
}

/**
 * Computes the strict intersection of two TokenScopes so scheduled/delegated executions
 * can never exceed either the caller principal or an assigned token scope policy.
 */
export function intersectTokenScopes(
  base: TokenScope,
  overlay: TokenScope,
  allSpaces: readonly Pick<Space, "id" | "parentId">[],
  options?: { readonly forceDenyHardDelete?: boolean | undefined },
): TokenScope {
  const intersectedSpaces = intersectAllowedSpaceSets(base, overlay, allSpaces);
  const fieldIntersectors = {
    permission: () => {
      const minRank = Math.min(PERMISSION_RANK[base.permission], PERMISSION_RANK[overlay.permission]);
      return PERMISSION_BY_RANK[Math.max(0, minRank - 1)] ?? "read";
    },
    spaceIds: () => intersectedSpaces.spaceIds,
    includeDescendants: () => intersectedSpaces.includeDescendants,
    tagAllowlist: () => intersectTagAllowlist(base.tagAllowlist, overlay.tagAllowlist),
    allowedEntityTypes: () =>
      intersectOptionalEntityTypes(base.allowedEntityTypes, overlay.allowedEntityTypes),
    allowedTrustTiers: () =>
      intersectOptionalTrustTiers(base.allowedTrustTiers, overlay.allowedTrustTiers),
    denyHardDelete: () =>
      options?.forceDenyHardDelete === true || base.denyHardDelete || overlay.denyHardDelete,
    allowGovernanceMutation: () =>
      base.allowGovernanceMutation === true && overlay.allowGovernanceMutation === true
        ? true
        : undefined,
  } as const satisfies { readonly [K in TokenScopeField]: () => TokenScope[K] };

  const tagAllowlist = fieldIntersectors.tagAllowlist();
  const allowedEntityTypes = fieldIntersectors.allowedEntityTypes();
  const allowedTrustTiers = fieldIntersectors.allowedTrustTiers();
  const allowGovernanceMutation = fieldIntersectors.allowGovernanceMutation();

  return {
    permission: fieldIntersectors.permission(),
    spaceIds: fieldIntersectors.spaceIds(),
    includeDescendants: fieldIntersectors.includeDescendants(),
    ...(tagAllowlist !== undefined ? { tagAllowlist } : {}),
    ...(allowedEntityTypes !== undefined ? { allowedEntityTypes } : {}),
    ...(allowedTrustTiers !== undefined ? { allowedTrustTiers } : {}),
    denyHardDelete: fieldIntersectors.denyHardDelete(),
    ...(allowGovernanceMutation === true ? { allowGovernanceMutation: true } : {}),
  };
}

/**
 * Maps a Quiet Autonomy execution mode onto a server-enforced TokenScope patch.
 * Hard delete is ALWAYS denied regardless of execution mode.
 */
export function quietModeToScopePatch(
  mode: ExecutionMode,
): Pick<TokenScope, "permission" | "denyHardDelete"> {
  switch (mode) {
    case EXECUTION_MODES.byKey.Autonomous:
      return { permission: TOKEN_PERMISSIONS.byKey.Write, denyHardDelete: true };
    case EXECUTION_MODES.byKey.SandboxOnly:
      return { permission: TOKEN_PERMISSIONS.byKey.Append, denyHardDelete: true };
    case EXECUTION_MODES.byKey.ReadOnly:
      return { permission: TOKEN_PERMISSIONS.byKey.Read, denyHardDelete: true };
    default:
      return assertNever(mode, "ExecutionMode");
  }
}

/**
 * Summarizes effective Quiet Autonomy guardrails for a TokenScope.
 * Under Quiet Autonomy, agents never hit intrusive pre-write approval prompts;
 * boundaries are enforced via space/tag scopes, hard-delete locks, and 1-click batch rollback.
 */
export function deriveQuietGovernanceSummary(scope: TokenScope): QuietGovernanceSummary {
  switch (scope.permission) {
    case TOKEN_PERMISSIONS.byKey.Admin:
      return {
        mode: EXECUTION_MODES.byKey.Autonomous,
        allowedActions: ["read", "append", "write", "soft_delete", "admin"],
        blockedActions: scope.denyHardDelete ? ["hard_delete"] : [],
        rollbackGuaranteed: true,
      };
    case TOKEN_PERMISSIONS.byKey.Write:
      return {
        mode: EXECUTION_MODES.byKey.Autonomous,
        allowedActions: ["read", "append", "write", "soft_delete"],
        blockedActions: ["hard_delete", "admin"],
        rollbackGuaranteed: true,
      };
    case TOKEN_PERMISSIONS.byKey.Append:
      return {
        mode: EXECUTION_MODES.byKey.SandboxOnly,
        allowedActions: ["read", "append"],
        blockedActions: ["write", "soft_delete", "hard_delete", "admin"],
        rollbackGuaranteed: true,
      };
    case TOKEN_PERMISSIONS.byKey.Read:
      return {
        mode: EXECUTION_MODES.byKey.ReadOnly,
        allowedActions: ["read"],
        blockedActions: ["append", "write", "soft_delete", "hard_delete", "admin"],
        rollbackGuaranteed: true,
      };
    default:
      return assertNever(scope.permission, "TokenPermission");
  }
}
