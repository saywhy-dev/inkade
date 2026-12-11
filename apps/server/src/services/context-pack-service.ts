import {
  asContextPackId,
  clamp,
  evaluateScopeAccess,
  formatContextPackEntityKey,
  INKADE_MCP_TOOL_NAMES,
  InkadeError,
  intersectEntityTypePatterns,
  resolveAllowedSpaceIds,
  slugifyContextPackName,
  summarizeEffectiveScope,
  type ConnectPingStatus,
  type ContextPack,
  type ContextPackId,
  type CreateContextPackInput,
  type EntityRef,
  type RenderedContextPack,
  type Space,
  type SpaceId,
  type UpdateContextPackInput,
} from "@inkade/core";
import type { ExecutionContext } from "../application/execution-context.ts";
import { assembleContextPack } from "../lib/context-pack-assembler.ts";
import { collectSpaceSubtreeIds } from "../lib/space-tree-utils.ts";
import { publishWorkspaceEntityChanged } from "../realtime/entity-events.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { Principal } from "../types.ts";
import type { AuditService } from "./audit-service.ts";
import {
  collectContextPackCandidates,
  resolveSavedViewEntityKeys,
} from "./context-pack/collect.ts";
import type { ContextPackServiceDeps } from "./context-pack/types.ts";
import {
  assertAdminPrincipal,
  buildScopeFilter,
  getAllWorkspaceSpaces,
  isUnrestrictedAdmin,
} from "./scope-guard.ts";

export type { ContextPackServiceDeps };

function resolvePackCandidateSpaceIds(
  principal: Principal,
  pack: ContextPack,
  allSpaces: readonly Space[],
): SpaceId[] | undefined {
  const allowedSpaces = resolveAllowedSpaceIds(principal.scope, allSpaces);
  if (pack.rules.spaceIds && pack.rules.spaceIds.length > 0) {
    const packSpaceSet = collectSpaceSubtreeIds(pack.rules.spaceIds, allSpaces);
    return allowedSpaces === "*"
      ? [...packSpaceSet]
      : [...packSpaceSet].filter((id) => allowedSpaces.has(id));
  }
  return allowedSpaces === "*" ? undefined : [...allowedSpaces];
}

export class ContextPackService {
  constructor(
    private readonly deps: ContextPackServiceDeps,
    private readonly sseHub: SseHub,
    private readonly audit?: AuditService,
  ) {}

  private isPackAccessible(
    principal: Principal,
    pack: ContextPack,
    allSpaces: readonly Space[],
  ): boolean {
    const filter = buildScopeFilter(principal, allSpaces);
    if (filter.isEmpty) {
      return false;
    }

    if (pack.rules.spaceIds !== undefined) {
      if (pack.rules.spaceIds.length === 0) return false;
      const expandedSpaces = collectSpaceSubtreeIds(pack.rules.spaceIds, allSpaces);
      const hasSpaceAccess = [...expandedSpaces].some(
        (spaceId) =>
          evaluateScopeAccess(principal.scope, "read", { entityType: "space", spaceId }, allSpaces)
            .allowed,
      );
      if (!hasSpaceAccess) return false;
    }

    if (pack.rules.entityTypes !== undefined) {
      if (pack.rules.entityTypes.length === 0) return false;
      if (
        filter.allowedEntityTypes !== undefined &&
        intersectEntityTypePatterns(pack.rules.entityTypes, filter.allowedEntityTypes).length === 0
      ) {
        return false;
      }
    }

    return true;
  }

  private sanitizePackForPrincipal(
    principal: Principal,
    pack: ContextPack,
    allSpaces: readonly Space[],
    visibleKeys?: ReadonlySet<string>,
  ): ContextPack {
    if (principal.scope.spaceIds === "*" && principal.scope.allowedEntityTypes === undefined) {
      return pack;
    }
    const allowedSpaceIds = pack.rules.spaceIds?.filter(
      (spaceId) =>
        evaluateScopeAccess(principal.scope, "read", { entityType: "space", spaceId }, allSpaces)
          .allowed,
    );
    const filterEntities = (refs: readonly EntityRef[]): EntityRef[] =>
      visibleKeys ? refs.filter((ref) => visibleKeys.has(formatContextPackEntityKey(ref))) : [];

    return {
      ...pack,
      rules: {
        ...pack.rules,
        ...(allowedSpaceIds !== undefined ? { spaceIds: allowedSpaceIds } : {}),
        pinnedEntities: filterEntities(pack.rules.pinnedEntities),
        excludedEntities: filterEntities(pack.rules.excludedEntities),
        summaryOnlyEntities: filterEntities(pack.rules.summaryOnlyEntities),
      },
    };
  }

  async listPacks(principal: Principal): Promise<readonly ContextPack[]> {
    const allSpaces = await getAllWorkspaceSpaces(this.deps.spaceRepo, principal.workspaceId);
    const packs = await this.deps.contextPackRepo.listContextPacks(principal.workspaceId);

    return packs
      .filter((pack) => this.isPackAccessible(principal, pack, allSpaces))
      .map((pack) => this.sanitizePackForPrincipal(principal, pack, allSpaces));
  }

  async createPack(
    principal: Principal,
    input: CreateContextPackInput,
  ): Promise<ContextPack> {
    const allSpaces = await getAllWorkspaceSpaces(this.deps.spaceRepo, principal.workspaceId);
    assertAdminPrincipal(principal, allSpaces);

    const slug = (input.slug?.trim() || slugifyContextPackName(input.name)).toLowerCase();
    const created = await this.deps.contextPackRepo.createContextPack(principal.workspaceId, {
      ...input,
      slug,
    });

    publishWorkspaceEntityChanged(this.sseHub, principal, {
      entity: "context_pack",
      action: "created",
      entityId: created.id,
      meta: { slug: created.slug },
    });
    return created;
  }

  async updatePack(
    principal: Principal,
    packId: ContextPackId | string,
    input: UpdateContextPackInput,
  ): Promise<ContextPack> {
    const allSpaces = await getAllWorkspaceSpaces(this.deps.spaceRepo, principal.workspaceId);
    assertAdminPrincipal(principal, allSpaces);

    const updated = await this.deps.contextPackRepo.updateContextPack(
      principal.workspaceId,
      asContextPackId(packId),
      input,
    );
    publishWorkspaceEntityChanged(this.sseHub, principal, {
      entity: "context_pack",
      action: "updated",
      entityId: updated.id,
      meta: { slug: updated.slug },
    });
    return updated;
  }

  async deletePack(principal: Principal, packId: ContextPackId | string): Promise<void> {
    const allSpaces = await getAllWorkspaceSpaces(this.deps.spaceRepo, principal.workspaceId);
    assertAdminPrincipal(principal, allSpaces);

    const cleanId = asContextPackId(packId);
    await this.deps.contextPackRepo.deleteContextPack(principal.workspaceId, cleanId);
    publishWorkspaceEntityChanged(this.sseHub, principal, {
      entity: "context_pack",
      action: "deleted",
      entityId: cleanId,
    });
  }

  async renderPackBySlug(
    principal: Principal,
    slug: string,
    maxTokensOverride?: number,
    ctx?: ExecutionContext,
  ): Promise<RenderedContextPack> {
    const pack = await this.deps.contextPackRepo.getContextPackBySlug(
      principal.workspaceId,
      slug.trim().toLowerCase(),
    );
    if (!pack) {
      throw new InkadeError("NOT_FOUND", `Context pack "${slug}" not found`);
    }

    const allSpaces = await getAllWorkspaceSpaces(this.deps.spaceRepo, principal.workspaceId);
    if (!this.isPackAccessible(principal, pack, allSpaces)) {
      throw new InkadeError(
        "FORBIDDEN",
        `Context pack "${slug}" is outside your allowed scope`,
      );
    }

    const candidateSpaceIds = resolvePackCandidateSpaceIds(principal, pack, allSpaces);
    const savedViewKeys = await resolveSavedViewEntityKeys(this.deps, principal, pack);
    const budgetTokens = clamp(maxTokensOverride ?? pack.maxTokens, 100, 200_000);

    const { candidates, unloadedBreakdown, unloadedOmittedCount } =
      await collectContextPackCandidates({
        deps: this.deps,
        principal,
        pack,
        allSpaces,
        candidateSpaceIds,
        savedViewKeys,
        budgetTokens,
      });

    const visibleKeys = new Set(candidates.map((c) => formatContextPackEntityKey(c.target)));
    const sanitizedPack = this.sanitizePackForPrincipal(principal, pack, allSpaces, visibleKeys);

    const baseRendered = assembleContextPack({
      pack: sanitizedPack,
      candidates,
      maxTokensOverride,
    });
    const combinedBreakdown =
      unloadedBreakdown.length > 0
        ? [...baseRendered.breakdown, ...unloadedBreakdown]
        : baseRendered.breakdown;
    const rendered: RenderedContextPack =
      unloadedOmittedCount > 0 || unloadedBreakdown.length > 0
        ? {
            ...baseRendered,
            truncated: baseRendered.truncated || unloadedOmittedCount > 0,
            omittedCount: baseRendered.omittedCount + unloadedOmittedCount,
            truncatedCount: combinedBreakdown.filter((b) => b.status === "truncated").length,
            breakdown: combinedBreakdown,
          }
        : baseRendered;

    if (principal.kind === "token" && this.audit) {
      await this.audit
        .recordCapturedEvent(
          principal,
          {
            action: "read_context_pack",
            resource: `context_pack:${pack.slug}`,
            spaceId: null,
            entityType: "context_pack",
            entityId: pack.id,
            decision: "allowed",
            summary: `Context pack "${pack.slug}" (${rendered.totalTokens}/${rendered.budgetTokens} tokens, ${rendered.items.length} items)`,
            reversible: false,
            irreversibleReason: null,
          },
          ctx,
        )
        .catch((err) => {
          console.warn("Context pack audit event failed:", pack.slug, err);
        });
    }

    return rendered;
  }

  async getConnectStatus(
    principal: Principal,
    requestOrigin: string,
  ): Promise<ConnectPingStatus & { readonly scopeSummary: ReturnType<typeof summarizeEffectiveScope> }> {
    const allSpaces = await getAllWorkspaceSpaces(this.deps.spaceRepo, principal.workspaceId);
    const scopeSummary = summarizeEffectiveScope(principal.scope, allSpaces);
    const packs = await this.listPacks(principal);

    let activeTokensCount = 0;
    let recentMcpCalls: ConnectPingStatus["recentMcpCalls"] = [];

    if (isUnrestrictedAdmin(principal)) {
      const tokens = await this.deps.tokenRuleRepo.listApiTokens(principal.workspaceId);
      activeTokensCount = tokens.filter((t) => t.revokedAt === null).length;
      const logs = await this.deps.auditRepo.listAuditLogs(principal.workspaceId, {
        transport: "mcp",
        limit: 12,
        offset: 0,
      });
      recentMcpCalls = logs.map((l) => ({
        id: l.id,
        action: l.action,
        resource: l.resource,
        decision: l.decision,
        tokenName: l.tokenName,
        createdAt: l.createdAt,
      }));
    } else if (principal.kind === "token") {
      activeTokensCount = 1;
    }

    const cleanOrigin = requestOrigin.replace(/\/+$/, "");
    return {
      ok: true,
      serverVersion: "0.1.0",
      mcpEndpoint: `${cleanOrigin}/mcp`,
      totalTools: INKADE_MCP_TOOL_NAMES.length,
      principalKind: principal.kind,
      activeTokensCount,
      contextPacksCount: packs.length,
      recentMcpCalls,
      scopeSummary,
    };
  }
}
