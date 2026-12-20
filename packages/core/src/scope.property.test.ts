import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { InkadeError } from "./errors.ts";
import { asProjectRuleId, asSpaceId, type SpaceId } from "./ids.ts";
import {
  evaluateProjectScopeRule,
  matchProjectScopeRule,
  matchProjectScopeRules,
  normalizeGitRemote,
  type ProjectScopeRuleCandidate,
} from "./scope-rules.ts";
import {
  ADMIN_USER_SCOPE,
  GOVERNANCE_MUTATION_ENTITY_TYPES,
  PERMISSION_RANK,
  assertGovernanceAllowed,
  evaluateScopeAccess,
  isTrustTierScopedEntityType,
  intersectEntityTypePatterns,
  intersectTokenScopes,
  matchesEntityTypePattern,
  resolveAllowedSpaceIds,
  summarizeEffectiveScope,
} from "./scope.ts";
import {
  CONTENT_TRUST_TIERS,
  CORE_ENTITY_TYPES,
  SCOPE_ACTIONS,
  TOKEN_PERMISSIONS,
  type ContentTrustTier,
  type EntityType,
  type EntityTypePattern,
  type ScopeAction,
  type ScopeTarget,
  type Space,
  type TokenPermission,
  type TokenScope,
} from "./types/index.ts";

const FC_OPTIONS = { seed: 42, numRuns: 100 } as const;

const SPACE_POOL: readonly SpaceId[] = [
  asSpaceId("spc_0"),
  asSpaceId("spc_1"),
  asSpaceId("spc_2"),
  asSpaceId("spc_3"),
  asSpaceId("spc_4"),
  asSpaceId("spc_5"),
];

const DANGLING_PARENTS: readonly SpaceId[] = [
  asSpaceId("spc_orphan_parent_a"),
  asSpaceId("spc_orphan_parent_b"),
];

const OUTSIDE_SPACE: SpaceId = asSpaceId("spc_outside");
const TAG_POOL: readonly string[] = ["public", "project/inkade", "ai", "draft", "secret"];

const PATTERN_POOL: readonly EntityTypePattern[] = [
  "*",
  "custom:*",
  "document",
  "outline_node",
  "task",
  "project",
  "space",
  "entity_comment",
  "workspace",
  "custom:invoice",
  "custom:spec",
];

const CONCRETE_ENTITY_POOL: readonly string[] = [
  ...CORE_ENTITY_TYPES.values,
  "custom:invoice",
  "custom:spec",
  "custom:other_item",
];

type SpaceNode = Pick<Space, "id" | "parentId">;

const arbSpaceGraph: fc.Arbitrary<readonly SpaceNode[]> = fc
  .subarray([...SPACE_POOL])
  .chain((ids) => {
    if (ids.length === 0) return fc.constant<readonly SpaceNode[]>([]);
    const parentChoices: readonly (SpaceId | null)[] = [null, ...SPACE_POOL, ...DANGLING_PARENTS];
    return fc
      .array(fc.constantFrom(...parentChoices), {
        minLength: ids.length,
        maxLength: ids.length,
      })
      .map((parents) =>
        ids.map((id, idx) => ({
          id,
          parentId: parents[idx] ?? null,
        })),
      );
  });

const arbPermission: fc.Arbitrary<TokenPermission> = fc.constantFrom(...TOKEN_PERMISSIONS.values);
const arbAction: fc.Arbitrary<ScopeAction> = fc.constantFrom(...SCOPE_ACTIONS.values);
const arbPatternList: fc.Arbitrary<EntityTypePattern[]> = fc.subarray([...PATTERN_POOL]);

const arbScope: fc.Arbitrary<TokenScope> = fc.record({
  permission: arbPermission,
  spaceIds: fc.oneof(fc.constant("*" as const), fc.subarray([...SPACE_POOL])),
  includeDescendants: fc.boolean(),
  tagAllowlist: fc.option(fc.subarray([...TAG_POOL]), { nil: undefined }),
  allowedEntityTypes: fc.option(arbPatternList, { nil: undefined }),
  denyHardDelete: fc.boolean(),
  allowGovernanceMutation: fc.constantFrom<boolean | undefined>(undefined, false, true),
});

const arbTarget: fc.Arbitrary<ScopeTarget> = fc.record({
  spaceId: fc.constantFrom<SpaceId | null>(null, ...SPACE_POOL, OUTSIDE_SPACE),
  entityType: fc.constantFrom<EntityType>(...CORE_ENTITY_TYPES.values),
  entitySubtype: fc.constantFrom<string | null | undefined>(
    undefined,
    null,
    "custom:invoice",
    "custom:spec",
  ),
  tags: fc.option(fc.subarray([...TAG_POOL]), { nil: undefined }),
});

interface CanonicalEffectiveScope {
  readonly permission: TokenPermission;
  readonly resolvedSpaces: "*" | readonly SpaceId[];
  readonly includeDescendants: boolean;
  readonly tagAllowlist: readonly string[] | undefined;
  readonly allowedEntityTypes: readonly EntityTypePattern[] | undefined;
  readonly denyHardDelete: boolean;
  readonly allowGovernanceMutation: boolean;
}

function canonicalizePatterns(
  patterns: readonly EntityTypePattern[] | undefined,
): readonly EntityTypePattern[] | undefined {
  if (patterns === undefined) return undefined;
  return intersectEntityTypePatterns(patterns, ["*"]);
}

function canonicalizeScope(
  scope: TokenScope,
  allSpaces: readonly SpaceNode[],
): CanonicalEffectiveScope {
  const resolved = resolveAllowedSpaceIds(scope, allSpaces);
  return {
    permission: scope.permission,
    resolvedSpaces: resolved === "*" ? "*" : [...resolved].sort(),
    includeDescendants: scope.spaceIds === "*" ? scope.includeDescendants : false,
    tagAllowlist:
      scope.tagAllowlist !== undefined ? [...new Set(scope.tagAllowlist)].sort() : undefined,
    allowedEntityTypes: canonicalizePatterns(scope.allowedEntityTypes),
    denyHardDelete: scope.denyHardDelete,
    allowGovernanceMutation: scope.allowGovernanceMutation === true,
  };
}

function computeExpectedReachable(
  seeds: readonly SpaceId[],
  includeDescendants: boolean,
  allSpaces: readonly SpaceNode[],
): Set<SpaceId> {
  const reachable = new Set<SpaceId>(seeds);
  if (!includeDescendants || reachable.size === 0) return reachable;
  let changed = true;
  while (changed) {
    changed = false;
    for (const node of allSpaces) {
      if (node.parentId !== null && reachable.has(node.parentId) && !reachable.has(node.id)) {
        reachable.add(node.id);
        changed = true;
      }
    }
  }
  return reachable;
}

describe("scope & scope-rules property invariants (fast-check)", () => {
  test("intersectEntityTypePatterns satisfies commutativity, associativity, idempotence, and subset soundness", () => {
    fc.assert(
      fc.property(arbPatternList, arbPatternList, arbPatternList, (a, b, c) => {
        const ab = intersectEntityTypePatterns(a, b);
        const ba = intersectEntityTypePatterns(b, a);

        // Commutativity
        expect(ab).toEqual(ba);

        // Associativity
        expect(intersectEntityTypePatterns(ab, c)).toEqual(
          intersectEntityTypePatterns(a, intersectEntityTypePatterns(b, c)),
        );

        // Idempotence
        expect(intersectEntityTypePatterns(ab, b)).toEqual(ab);
        expect(intersectEntityTypePatterns(a, a)).toEqual([...(canonicalizePatterns(a) ?? [])]);

        // Identity & zero elements
        expect(intersectEntityTypePatterns(a, ["*"])).toEqual([...(canonicalizePatterns(a) ?? [])]);
        expect(intersectEntityTypePatterns(a, [])).toEqual([]);

        // Subset soundness on concrete entity types & custom:* subtypes
        for (const concrete of CONCRETE_ENTITY_POOL) {
          const matchesAb = ab.some((pattern) => matchesEntityTypePattern(concrete, pattern));
          const matchesA = a.some((pattern) => matchesEntityTypePattern(concrete, pattern));
          const matchesB = b.some((pattern) => matchesEntityTypePattern(concrete, pattern));
          expect(matchesAb).toBe(matchesA && matchesB);
        }
      }),
      FC_OPTIONS,
    );
  });

  test("resolveAllowedSpaceIds terminates on arbitrary cyclic/orphan graphs, is stable across permutations, and equals the least descendant fixpoint", () => {
    fc.assert(
      fc.property(arbSpaceGraph, arbScope, (spaces, scope) => {
        const first = resolveAllowedSpaceIds(scope, spaces);
        const second = resolveAllowedSpaceIds(scope, spaces);
        const reversed = resolveAllowedSpaceIds(scope, [...spaces].reverse());

        if (scope.spaceIds === "*") {
          expect(first).toBe("*");
          expect(second).toBe("*");
          expect(reversed).toBe("*");
          return;
        }

        expect(first).not.toBe("*");
        expect(second).not.toBe("*");
        expect(reversed).not.toBe("*");
        if (first === "*" || second === "*" || reversed === "*") return;

        // Stability & permutation invariance
        expect([...first].sort()).toEqual([...second].sort());
        expect([...first].sort()).toEqual([...reversed].sort());

        // Exact least fixpoint oracle
        const expected = computeExpectedReachable(scope.spaceIds, scope.includeDescendants, spaces);
        expect([...first].sort()).toEqual([...expected].sort());

        // Seed monotonicity
        for (const seed of scope.spaceIds) {
          expect(first.has(seed)).toBe(true);
        }

        // Descendant closure when enabled, zero expansion when disabled
        if (!scope.includeDescendants) {
          expect(first.size).toBe(new Set(scope.spaceIds).size);
        } else {
          for (const node of spaces) {
            if (node.parentId !== null && first.has(node.parentId)) {
              expect(first.has(node.id)).toBe(true);
            }
          }
        }
      }),
      FC_OPTIONS,
    );
  });

  test("intersectTokenScopes satisfies commutativity, associativity, idempotence, permission ceiling, and irreversible denyHardDelete OR transitivity", () => {
    fc.assert(
      fc.property(arbSpaceGraph, arbScope, arbScope, arbScope, (spaces, a, b, c) => {
        const ab = intersectTokenScopes(a, b, spaces);
        const ba = intersectTokenScopes(b, a, spaces);

        // Commutativity
        expect(canonicalizeScope(ab, spaces)).toEqual(canonicalizeScope(ba, spaces));

        // Associativity
        const ab_c = intersectTokenScopes(ab, c, spaces);
        const bc = intersectTokenScopes(b, c, spaces);
        const a_bc = intersectTokenScopes(a, bc, spaces);
        expect(canonicalizeScope(ab_c, spaces)).toEqual(canonicalizeScope(a_bc, spaces));

        // Idempotence
        const aa = intersectTokenScopes(a, a, spaces);
        expect(canonicalizeScope(aa, spaces)).toEqual(canonicalizeScope(a, spaces));
        expect(canonicalizeScope(intersectTokenScopes(aa, a, spaces), spaces)).toEqual(
          canonicalizeScope(aa, spaces),
        );

        // Permission ceiling: never exceeds either parent
        const expectedMinRank = Math.min(PERMISSION_RANK[a.permission], PERMISSION_RANK[b.permission]);
        expect(PERMISSION_RANK[ab.permission]).toBe(expectedMinRank);
        expect(PERMISSION_RANK[ab.permission]).toBeLessThanOrEqual(PERMISSION_RANK[a.permission]);
        expect(PERMISSION_RANK[ab.permission]).toBeLessThanOrEqual(PERMISSION_RANK[b.permission]);

        // Irreversible OR transitivity for denyHardDelete
        expect(ab.denyHardDelete).toBe(a.denyHardDelete || b.denyHardDelete);
        if (a.denyHardDelete) {
          expect(intersectTokenScopes(a, ADMIN_USER_SCOPE, spaces).denyHardDelete).toBe(true);
          expect(intersectTokenScopes(ADMIN_USER_SCOPE, a, spaces).denyHardDelete).toBe(true);
        }
        expect(
          intersectTokenScopes(a, b, spaces, { forceDenyHardDelete: true }).denyHardDelete,
        ).toBe(true);

        // Governance mutation requires explicit true on BOTH sides
        expect(ab.allowGovernanceMutation === true).toBe(
          a.allowGovernanceMutation === true && b.allowGovernanceMutation === true,
        );

        // Wildcard space intersection preserves includeDescendants only when BOTH parents allow it
        if (a.spaceIds === "*" && b.spaceIds === "*") {
          expect(ab.spaceIds).toBe("*");
          expect(ab.includeDescendants).toBe(a.includeDescendants && b.includeDescendants);
        }
      }),
      FC_OPTIONS,
    );
  });

  test("evaluateScopeAccess is strictly fail-closed on empty/missing metadata and monotone under scope narrowing", () => {
    fc.assert(
      fc.property(
        arbSpaceGraph,
        arbScope,
        arbScope,
        arbAction,
        arbTarget,
        (spaces, base, overlay, action, target) => {
          // 1. Fail-closed when allowedEntityTypes is explicitly empty [] (denies ALL entities incl. spaces)
          const emptyEntityScope: TokenScope = { ...base, allowedEntityTypes: [] };
          expect(evaluateScopeAccess(emptyEntityScope, action, target, spaces).allowed).toBe(false);

          // 2. Fail-closed on missing/empty tags for non-space entities
          if (target.entityType !== "space" && base.tagAllowlist !== undefined) {
            const noTags = evaluateScopeAccess(base, action, { ...target, tags: undefined }, spaces);
            const emptyTags = evaluateScopeAccess(base, action, { ...target, tags: [] }, spaces);
            expect(noTags.allowed).toBe(false);
            expect(emptyTags.allowed).toBe(false);
          }

          // 3. Null target spaceId fails closed whenever scope is restricted to concrete space IDs
          if (base.spaceIds !== "*") {
            const nullSpaceTarget = evaluateScopeAccess(
              base,
              action,
              { ...target, spaceId: null },
              spaces,
            );
            expect(nullSpaceTarget.allowed).toBe(false);
          }

          // 4. hard_delete is always blocked when denyHardDelete is true
          if (base.denyHardDelete) {
            expect(evaluateScopeAccess(base, "hard_delete", target, spaces).allowed).toBe(false);
          }

          // 5. Narrowing via intersection NEVER turns denied -> allowed
          const baseDecision = evaluateScopeAccess(base, action, target, spaces);
          const overlayDecision = evaluateScopeAccess(overlay, action, target, spaces);
          const narrowed = intersectTokenScopes(base, overlay, spaces);
          const narrowedDecision = evaluateScopeAccess(narrowed, action, target, spaces);

          if (!baseDecision.allowed || !overlayDecision.allowed) {
            expect(narrowedDecision.allowed).toBe(false);
          }

          // 6. Direct field narrowing never turns denied -> allowed
          const stricter: TokenScope = {
            ...base,
            includeDescendants: false,
            denyHardDelete: true,
            allowGovernanceMutation: false,
          };
          if (!baseDecision.allowed) {
            expect(evaluateScopeAccess(stricter, action, target, spaces).allowed).toBe(false);
          }

          // 7. Summary and governance gate invariants
          const summary = summarizeEffectiveScope(base, spaces);
          expect(summary.allowGovernanceMutation).toBe(base.allowGovernanceMutation === true);
          expect(() => assertGovernanceAllowed("user", base, "token.create")).not.toThrow();
          if (base.allowGovernanceMutation === true) {
            expect(() => assertGovernanceAllowed("token", base, "token.create")).not.toThrow();
          } else {
            expect(() => assertGovernanceAllowed("token", base, "token.create")).toThrow(
              InkadeError,
            );
          }
        },
      ),
      FC_OPTIONS,
    );
  });

  test("scope-rules normalizeGitRemote canonicalizes equivalent protocols idempotently and rule evaluation never escalates privileges", () => {
    const arbSegment = fc.stringMatching(/^[a-zA-Z][a-zA-Z0-9-]{0,12}$/);
    const arbHost = fc
      .tuple(arbSegment, fc.constantFrom("com", "org", "io", "internal"))
      .map(([name, tld]) => `${name}.${tld}`);

    // Protocol canonicalization + idempotence
    fc.assert(
      fc.property(
        arbHost,
        arbSegment,
        arbSegment,
        fc.integer({ min: 22, max: 65535 }),
        fc.constantFrom("", ".git", ".GIT"),
        fc.constantFrom("", "/", "///"),
        (host, owner, repo, port, gitSuffix, slashSuffix) => {
          const expected = `${host}/${owner}/${repo}`.toLowerCase();
          const variants = [
            `https://${host}/${owner}/${repo}${gitSuffix}${slashSuffix}`,
            `http://user:token@${host}/${owner}/${repo}${gitSuffix}${slashSuffix}`,
            `git@${host}:${owner}/${repo}${gitSuffix}${slashSuffix}`,
            `ssh://git@${host}:${port}/${owner}/${repo}${gitSuffix}${slashSuffix}`,
            `${host}\\${owner}\\${repo}${gitSuffix}`,
          ];

          for (const raw of variants) {
            const normalized = normalizeGitRemote(raw);
            expect(normalized).toBe(expected);
            expect(normalizeGitRemote(normalized)).toBe(normalized);
            expect(normalized).toBe(normalized.toLowerCase());
            expect(normalized.includes("\\")).toBe(false);
            expect(normalized.endsWith("/")).toBe(false);
          }
        },
      ),
      FC_OPTIONS,
    );

    // Non-escalation and priority ordering across arbitrary overlapping rules
    const arbRule: fc.Arbitrary<ProjectScopeRuleCandidate> = fc
      .tuple(
        fc.integer({ min: 1, max: 9999 }),
        fc.constantFrom<"git_remote" | "repo_name" | "path_glob">(
          "git_remote",
          "repo_name",
          "path_glob",
        ),
        fc.boolean(),
        fc.array(fc.constantFrom(...SPACE_POOL), { maxLength: 6 }),
        fc.array(fc.constantFrom(...SPACE_POOL), { maxLength: 6 }),
        fc.integer({ min: -50, max: 100 }),
      )
      .map(([seq, matchType, matchesTarget, writableSpaceIds, readonlySpaceIds, priority]) => {
        const pattern =
          matchType === "git_remote"
            ? matchesTarget
              ? "github.com/acme/inkade"
              : "github.com/other/repo"
            : matchType === "repo_name"
              ? matchesTarget
                ? "inkade"
                : "unrelated"
              : matchesTarget
                ? "**/work/inkade/**"
                : "**/personal/other/**";
        return {
          id: asProjectRuleId(`rul_${seq}_${matchType}`),
          matchType,
          pattern,
          writableSpaceIds,
          readonlySpaceIds,
          priority,
        };
      });

    fc.assert(
      fc.property(
        fc.array(arbRule, { minLength: 1, maxLength: 8 }),
        fc.subarray([...SPACE_POOL]),
        (rules, broadExtraSpaces) => {
          const ctx = {
            repoName: "inkade",
            gitRemote: "git@github.com:Acme/Inkade.git",
            localPath: "/Users/dev/work/inkade/packages/core",
          };

          const matches = matchProjectScopeRules(ctx, rules);
          const winner = matchProjectScopeRule(ctx, rules);
          expect(winner).toEqual(matches[0] ?? null);

          for (const rule of rules) {
            expect(evaluateProjectScopeRule(rule, "")).toBe(false);
            expect(evaluateProjectScopeRule(rule, "   ")).toBe(false);
            expect(evaluateProjectScopeRule(rule, {})).toBe(false);
          }

          const indexByRule = new Map(rules.map((r, i) => [r, i]));
          for (let i = 1; i < matches.length; i += 1) {
            const prev = matches[i - 1];
            const curr = matches[i];
            if (!prev || !curr) continue;
            expect(prev.rule.priority).toBeGreaterThanOrEqual(curr.rule.priority);
            if (prev.rule.priority === curr.rule.priority) {
              expect(indexByRule.get(prev.rule) ?? -1).toBeLessThan(
                indexByRule.get(curr.rule) ?? -1,
              );
            }
          }

          for (const m of matches) {
            const rawWritable = new Set(m.rule.writableSpaceIds);
            const rawReadonly = new Set(m.rule.readonlySpaceIds);
            expect(new Set(m.writableSpaceIds).size).toBe(m.writableSpaceIds.length);
            expect(new Set(m.readonlySpaceIds).size).toBe(m.readonlySpaceIds.length);
            for (const id of m.writableSpaceIds) {
              expect(rawWritable.has(id)).toBe(true);
            }
            for (const id of m.readonlySpaceIds) {
              expect(rawReadonly.has(id)).toBe(true);
            }
            const expectedReadable = [...new Set([...m.writableSpaceIds, ...m.readonlySpaceIds])];
            expect([...m.allReadableSpaceIds].sort()).toEqual(expectedReadable.sort());
          }

          if (winner) {
            const minPriority = Math.min(...rules.map((r) => r.priority));
            const lowerBroadRule: ProjectScopeRuleCandidate = {
              id: asProjectRuleId("rul_lower_broad"),
              matchType: "path_glob",
              pattern: "**/work/**",
              writableSpaceIds: [...SPACE_POOL, ...broadExtraSpaces],
              readonlySpaceIds: [],
              priority: minPriority - 1,
            };
            const winnerWithBroad = matchProjectScopeRule(ctx, [...rules, lowerBroadRule]);
            expect(winnerWithBroad?.rule.id).toBe(winner.rule.id);
            expect(winnerWithBroad?.writableSpaceIds).toEqual(winner.writableSpaceIds);
            expect(winnerWithBroad?.readonlySpaceIds).toEqual(winner.readonlySpaceIds);
            expect(winnerWithBroad?.allReadableSpaceIds).toEqual(winner.allReadableSpaceIds);
          }
        },
      ),
      FC_OPTIONS,
    );
  });
});

describe("V3.2 open-object scope/governance properties (fast-check)", () => {
  const arbSlug = fc.stringMatching(/^[a-z][a-z0-9_]{0,20}$/);
  const arbTier = fc.constantFrom<ContentTrustTier>(...CONTENT_TRUST_TIERS.values);
  const SPACE_NODES: readonly Pick<Space, "id" | "parentId">[] = SPACE_POOL.map((id) => ({
    id,
    parentId: null,
  }));

  test("custom:* is always trust-tier scoped and both wildcard/exact entity patterns enforce it", () => {
    fc.assert(
      fc.property(arbSlug, arbTier, (slug, tier) => {
        const entityType = `custom:${slug}` as const;
        const target = { entityType, spaceId: SPACE_POOL[0]!, trustTier: tier };
        const otherTier = CONTENT_TRUST_TIERS.values[(CONTENT_TRUST_TIERS.values.indexOf(tier) + 1) % CONTENT_TRUST_TIERS.values.length]!;
        expect(isTrustTierScopedEntityType(entityType)).toBe(true);

        const base: TokenScope = {
          permission: "read",
          spaceIds: "*",
          includeDescendants: true,
          allowedEntityTypes: ["custom:*"],
          allowedTrustTiers: [tier],
          denyHardDelete: true,
        };
        expect(evaluateScopeAccess(base, "read", target, SPACE_NODES).allowed).toBe(true);
        expect(evaluateScopeAccess({ ...base, allowedTrustTiers: [otherTier] }, "read", target, SPACE_NODES).allowed).toBe(false);
        expect(evaluateScopeAccess({ ...base, allowedTrustTiers: undefined }, "read", target, SPACE_NODES).allowed).toBe(true);
        expect(evaluateScopeAccess({ ...base, allowedEntityTypes: [entityType] }, "read", target, SPACE_NODES).allowed).toBe(true);
        expect(evaluateScopeAccess({ ...base, allowedEntityTypes: ["custom:*"] }, "read", target, SPACE_NODES).allowed).toBe(true);
        expect(evaluateScopeAccess({ ...base, allowedEntityTypes: ["custom:other"] }, "read", target, SPACE_NODES).allowed).toBe(false);
      }),
      FC_OPTIONS,
    );
  });

  test("all six scope mouths stay fail-closed for arbitrary custom objects", () => {
    fc.assert(
      fc.property(arbSlug, arbTier, fc.subarray([...TAG_POOL]), (slug, tier, tags) => {
        const entityType = `custom:${slug}` as const;
        const target = {
          entityType,
          spaceId: SPACE_POOL[0]!,
          tags,
          trustTier: tier,
        };
        const unrestricted: TokenScope = {
          permission: "write",
          spaceIds: "*",
          includeDescendants: true,
          allowedEntityTypes: ["custom:*"],
          allowedTrustTiers: [tier],
          denyHardDelete: true,
        };
        expect(evaluateScopeAccess(unrestricted, "write", target, SPACE_NODES).allowed).toBe(true);

        // spaceIds mouth
        expect(evaluateScopeAccess({ ...unrestricted, spaceIds: [SPACE_POOL[1]!] }, "write", target, SPACE_NODES).allowed).toBe(false);
        // tagAllowlist mouth
        expect(evaluateScopeAccess({ ...unrestricted, tagAllowlist: TAG_POOL.filter((t) => !tags.includes(t)) }, "write", target, SPACE_NODES).allowed).toBe(false);
        // allowedEntityTypes mouth
        expect(evaluateScopeAccess({ ...unrestricted, allowedEntityTypes: ["custom:other"] }, "write", target, SPACE_NODES).allowed).toBe(false);
        // allowedTrustTiers mouth
        const otherTier = CONTENT_TRUST_TIERS.values[(CONTENT_TRUST_TIERS.values.indexOf(tier) + 1) % CONTENT_TRUST_TIERS.values.length]!;
        expect(evaluateScopeAccess({ ...unrestricted, allowedTrustTiers: [otherTier] }, "write", target, SPACE_NODES).allowed).toBe(false);
        // permission mouth
        expect(evaluateScopeAccess({ ...unrestricted, permission: "append" }, "write", target, SPACE_NODES).allowed).toBe(false);
        // denyHardDelete mouth
        expect(evaluateScopeAccess({ ...unrestricted, permission: "admin" }, "hard_delete", target, SPACE_NODES).allowed).toBe(false);
        expect(evaluateScopeAccess({ ...unrestricted, permission: "admin", denyHardDelete: false }, "hard_delete", target, SPACE_NODES).allowed).toBe(true);
      }),
      FC_OPTIONS,
    );
  });

  test("object_type governance mutation is an exact boolean gate for every caller", () => {
    fc.assert(
      fc.property(fc.boolean(), fc.constantFrom("write", "soft_delete", "admin"), (allow, action) => {
        expect(GOVERNANCE_MUTATION_ENTITY_TYPES.has("object_type")).toBe(true);
        const scope: TokenScope = {
          permission: "admin",
          spaceIds: "*",
          includeDescendants: true,
          denyHardDelete: false,
          ...(allow ? { allowGovernanceMutation: true } : {}),
        };
        const target = { entityType: "object_type" as const, spaceId: null };
        expect(evaluateScopeAccess(scope, action, target, SPACE_NODES).allowed).toBe(allow);
        expect(evaluateScopeAccess(scope, "read", target, SPACE_NODES).allowed).toBe(true);
      }),
      FC_OPTIONS,
    );
  });
});
