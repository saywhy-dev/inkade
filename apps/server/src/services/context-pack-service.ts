import {
  INKADE_MCP_TOOL_NAMES,
  InkadeError,
  asContextPackId,
  asWorkspaceId,
  clamp,
  countBpeTokens,
  evaluateScopeAccess,
  isDocumentSavedView,
  isSystemInternalDocument,
  resolveAllowedSpaceIds,
  slugifyContextPackName,
  summarizeEffectiveScope,
  type ConnectPingStatus,
  type ContextPack,
  type ContextPackDocBreakdownItem,
  type ContextPackId,
  type CreateContextPackInput,
  type DocumentId,
  type DocumentKind,
  type DocumentRecord,
  type RenderedContextPack,
  type Space,
  type SpaceId,
  type UpdateContextPackInput,
} from "@inkade/core";
import {
  assembleContextPack,
  formatContextSectionHeader,
  type AssembleContextPackCandidate,
} from "../lib/context-pack-assembler.ts";
import { collectSpaceSubtreeIds } from "../lib/space-tree-utils.ts";
import { deriveDocumentTrustTier } from "../lib/trust.ts";
import type {
  AuditRepo,
  ContextPackRepo,
  DocumentRepo,
  OutlineRepo,
  RevisionLinkRepo,
  SpaceRepo,
  TokenRuleRepo,
  WorkspaceRepo,
} from "@inkade/db";
import type { ExecutionContext } from "../application/execution-context.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { Principal } from "../types.ts";
import type { AuditService } from "./audit-service.ts";
import {
  assertAdminPrincipal,
  getAllWorkspaceSpaces,
  isUnrestrictedAdmin,
  iterateDocumentSummaryBatches,
} from "./scope-guard.ts";
import type { ViewQueryService } from "./view-query-service.ts";
import { publishWorkspaceEntityChanged } from "../realtime/entity-events.ts";

function resolvePackCandidateSpaceIds(
  principal: Principal,
  pack: ContextPack,
  allSpaces: readonly Awaited<ReturnType<typeof getAllWorkspaceSpaces>>[number][],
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
    private readonly deps: {
      readonly contextPackRepo: ContextPackRepo;
      readonly documentRepo: DocumentRepo;
      readonly outlineRepo: OutlineRepo;
      readonly revisionLinkRepo?: RevisionLinkRepo | undefined;
      readonly spaceRepo: SpaceRepo;
      readonly workspaceRepo: WorkspaceRepo;
      readonly tokenRuleRepo: TokenRuleRepo;
      readonly auditRepo: AuditRepo;
      readonly viewQuery: ViewQueryService;
    },
    private readonly sseHub: SseHub,
    private readonly audit?: AuditService,
  ) {}

  private isPackAccessible(
    principal: Principal,
    pack: ContextPack,
    allSpaces: readonly Space[],
  ): boolean {
    const targetSpaces = pack.rules.spaceIds;
    if (!targetSpaces || targetSpaces.length === 0) return true;
    return targetSpaces.some(
      (spaceId) =>
        evaluateScopeAccess(principal.scope, "read", { spaceId, resourceType: "space" }, allSpaces)
          .allowed,
    );
  }

  private sanitizePackForPrincipal(
    principal: Principal,
    pack: ContextPack,
    allSpaces: readonly Space[],
    visibleDocIds?: ReadonlySet<string>,
  ): ContextPack {
    if (principal.scope.spaceIds === "*") {
      return pack;
    }
    const allowedSpaceIds = pack.rules.spaceIds?.filter(
      (spaceId) =>
        evaluateScopeAccess(principal.scope, "read", { spaceId, resourceType: "space" }, allSpaces)
          .allowed,
    );
    const filterDocIds = (ids: readonly DocumentId[] | undefined): DocumentId[] | undefined => {
      if (!ids) return undefined;
      if (!visibleDocIds) return [];
      return ids.filter((id) => visibleDocIds.has(id));
    };
    return {
      ...pack,
      rules: {
        ...pack.rules,
        ...(allowedSpaceIds !== undefined ? { spaceIds: allowedSpaceIds } : {}),
        ...(pack.rules.pinnedDocIds !== undefined
          ? { pinnedDocIds: filterDocIds(pack.rules.pinnedDocIds) }
          : {}),
        ...(pack.rules.excludedDocIds !== undefined
          ? { excludedDocIds: filterDocIds(pack.rules.excludedDocIds) }
          : {}),
        ...(pack.rules.summaryOnlyDocIds !== undefined
          ? { summaryOnlyDocIds: filterDocIds(pack.rules.summaryOnlyDocIds) }
          : {}),
      },
    };
  }

  async listPacks(principal: Principal): Promise<readonly ContextPack[]> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.spaceRepo,
      principal.workspaceId,
    );
    const packs = await this.deps.contextPackRepo.listContextPacks(principal.workspaceId);

    // Filter space-pinned packs out if caller has zero overlapping access on explicitly targeted spaces
    return packs
      .filter((pack) => this.isPackAccessible(principal, pack, allSpaces))
      .map((pack) => this.sanitizePackForPrincipal(principal, pack, allSpaces));
  }

  async createPack(
    principal: Principal,
    input: CreateContextPackInput,
  ): Promise<ContextPack> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.spaceRepo,
      principal.workspaceId,
    );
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
    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.spaceRepo,
      principal.workspaceId,
    );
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
    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.spaceRepo,
      principal.workspaceId,
    );
    assertAdminPrincipal(principal, allSpaces);

    const cleanId = asContextPackId(packId);
    await this.deps.contextPackRepo.deleteContextPack(principal.workspaceId, cleanId);
    publishWorkspaceEntityChanged(this.sseHub, principal, {
      entity: "context_pack",
      action: "deleted",
      entityId: cleanId,
    });
  }

  private async buildCandidateBody(
    workspaceId: string,
    doc: DocumentRecord,
    summaryOnly = false,
  ): Promise<string> {
    if (summaryOnly) {
      const parts: string[] = [];
      const excerpt = (doc.excerpt || doc.contentText.slice(0, 320)).trim();
      if (excerpt) {
        parts.push(excerpt);
      }
      if (this.deps.revisionLinkRepo) {
        const highlights = await this.deps.revisionLinkRepo.listDocumentHighlights(
          asWorkspaceId(workspaceId),
          doc.id,
        );
        const topHighlights = highlights.slice(0, 8);
        if (topHighlights.length > 0) {
          parts.push(
            "### Highlights",
            ...topHighlights.map((hl) =>
              hl.noteMarkdown.trim()
                ? `- "${hl.quote.trim()}" — ${hl.noteMarkdown.trim()}`
                : `- "${hl.quote.trim()}"`,
            ),
          );
        }
      }
      return parts.join("\n\n") || doc.title;
    }

    if (doc.kind === "outline") {
      const nodes = await this.deps.outlineRepo.listOutlineNodes(doc.id);
      const active = nodes.filter((n) => n.deletedAt === null);
      if (active.length > 0) {
        const lines = active.map((n) => {
          const check = n.checked === true ? "[x] " : n.checked === false ? "[ ] " : "";
          const text = (n.contentText || n.contentMarkdown).trim();
          const note = (n.noteText || n.noteMarkdown || "").trim();
          return note ? `- ${check}${text}\n  ${note}` : `- ${check}${text}`;
        });
        return lines.join("\n");
      }
    }
    return (doc.contentMarkdown || doc.contentText || "").trim();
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

    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.spaceRepo,
      principal.workspaceId,
    );

    if (!this.isPackAccessible(principal, pack, allSpaces)) {
      throw new InkadeError(
        "FORBIDDEN",
        `Context pack "${slug}" targets spaces outside your allowed scope`,
      );
    }

    const candidateSpaceIds = resolvePackCandidateSpaceIds(principal, pack, allSpaces);
    const savedViewDocIds = await this.resolveSavedViewDocIds(principal, pack);

    const cutoffIso =
      pack.rules.recentDays && pack.rules.recentDays > 0
        ? new Date(Date.now() - pack.rules.recentDays * 86_400_000).toISOString()
        : null;
    const pinnedSet = new Set(pack.rules.pinnedDocIds ?? []);
    const summaryOnlySet = new Set(pack.rules.summaryOnlyDocIds ?? []);
    const excludedSet = new Set(pack.rules.excludedDocIds ?? []);
    const ruleTags = pack.rules.tags ?? [];
    const ruleKinds = pack.rules.allowedKinds;
    const scopeKinds = principal.scope.allowedKinds;
    const effectiveAllowedKinds: readonly DocumentKind[] | undefined =
      ruleKinds && scopeKinds
        ? ruleKinds.filter((k) => scopeKinds.includes(k))
        : (ruleKinds ?? scopeKinds);

    const summaryEmpty =
      (candidateSpaceIds !== undefined && candidateSpaceIds.length === 0) ||
      (effectiveAllowedKinds !== undefined && effectiveAllowedKinds.length === 0);

    const pinnedCandidates = await this.collectPinnedPackCandidates({
      principal,
      pack,
      allSpaces,
      pinnedSet,
      summaryOnlySet,
      excludedSet,
    });

    const budgetTokens = clamp(maxTokensOverride ?? pack.maxTokens, 100, 200_000);
    const { lazyCandidates, unloadedBreakdown, unloadedOmittedCount } =
      await this.collectLazyPackCandidates({
        principal,
        pack,
        allSpaces,
        budgetTokens,
        pinnedCandidates,
        pinnedSet,
        summaryOnlySet,
        excludedSet,
        savedViewDocIds,
        candidateSpaceIds,
        effectiveAllowedKinds,
        ruleTags,
        cutoffIso,
        summaryEmpty,
      });

    const visibleDocIds = new Set<string>([
      ...pinnedCandidates.map((c) => c.doc.id),
      ...lazyCandidates.map((c) => c.doc.id),
    ]);
    const sanitizedPack = this.sanitizePackForPrincipal(principal, pack, allSpaces, visibleDocIds);

    const baseRendered = assembleContextPack({
      pack: sanitizedPack,
      candidates: [...pinnedCandidates, ...lazyCandidates],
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
            documentId: null,
            decision: "allowed",
            summary: `Context pack "${pack.slug}" (${rendered.totalTokens}/${rendered.budgetTokens} tokens, ${rendered.items.length} docs)`,
            beforeRevisionId: null,
            afterRevisionId: null,
            diffPreview: null,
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

  private async resolveSavedViewDocIds(
    principal: Principal,
    pack: ContextPack,
  ): Promise<Set<string> | null> {
    if (!pack.rules.savedViewId) return null;
    const view = await this.deps.workspaceRepo.getSavedViewById(
      principal.workspaceId,
      pack.rules.savedViewId,
    );
    if (!view || !isDocumentSavedView(view)) {
      return new Set();
    }
    const viewRes = await this.deps.viewQuery.queryView(principal, {
      ...(view.filter.spaceId ? { spaceId: view.filter.spaceId } : {}),
      ...(view.filter.kind ? { kind: view.filter.kind } : {}),
      ...(view.filter.tag ? { tag: view.filter.tag } : {}),
      ...(view.filter.pinnedOnly !== undefined ? { pinnedOnly: view.filter.pinnedOnly } : {}),
      ...(view.filter.unreadOnly !== undefined ? { unreadOnly: view.filter.unreadOnly } : {}),
      ...(view.filter.query ? { query: view.filter.query } : {}),
      ...(view.filter.propertyFilter ? { propertyFilter: view.filter.propertyFilter } : {}),
      limit: 500,
      offset: 0,
    });
    return new Set(viewRes.documents.map((d) => d.id));
  }

  private async collectPinnedPackCandidates(params: {
    readonly principal: Principal;
    readonly pack: ContextPack;
    readonly allSpaces: readonly Awaited<ReturnType<typeof getAllWorkspaceSpaces>>[number][];
    readonly pinnedSet: ReadonlySet<DocumentRecord["id"]>;
    readonly summaryOnlySet: ReadonlySet<string>;
    readonly excludedSet: ReadonlySet<string>;
  }): Promise<AssembleContextPackCandidate[]> {
    const { principal, pack, allSpaces, pinnedSet, summaryOnlySet, excludedSet } = params;
    const pinnedCandidates: AssembleContextPackCandidate[] = [];
    for (const pinnedId of pinnedSet) {
      const doc = await this.deps.documentRepo.getDocumentById(principal.workspaceId, pinnedId);
      if (!doc || doc.trashedAt !== null) continue;
      if (pack.rules.excludeSystem !== false && isSystemInternalDocument(doc)) continue;
      if (
        !evaluateScopeAccess(
          principal.scope,
          "read",
          { spaceId: doc.spaceId, kind: doc.kind, tags: doc.tags },
          allSpaces,
        ).allowed
      ) {
        continue;
      }
      const isExcluded = excludedSet.has(doc.id);
      const isSummaryOnly = summaryOnlySet.has(doc.id);
      const bodyText = isExcluded
        ? ""
        : await this.buildCandidateBody(principal.workspaceId, doc, isSummaryOnly);
      pinnedCandidates.push({
        doc,
        bodyText,
        explicitPinned: true,
        summaryOnly: isSummaryOnly,
        excluded: isExcluded,
      });
    }
    pinnedCandidates.sort((a, b) => b.doc.updatedAt.localeCompare(a.doc.updatedAt));
    return pinnedCandidates;
  }

  private async collectLazyPackCandidates(params: {
    readonly principal: Principal;
    readonly pack: ContextPack;
    readonly allSpaces: readonly Awaited<ReturnType<typeof getAllWorkspaceSpaces>>[number][];
    readonly budgetTokens: number;
    readonly pinnedCandidates: readonly AssembleContextPackCandidate[];
    readonly pinnedSet: ReadonlySet<string>;
    readonly summaryOnlySet: ReadonlySet<string>;
    readonly excludedSet: ReadonlySet<string>;
    readonly savedViewDocIds: ReadonlySet<string> | null;
    readonly candidateSpaceIds: readonly SpaceId[] | undefined;
    readonly effectiveAllowedKinds: readonly DocumentKind[] | undefined;
    readonly ruleTags: readonly string[];
    readonly cutoffIso: string | null;
    readonly summaryEmpty: boolean;
  }): Promise<{
    readonly lazyCandidates: AssembleContextPackCandidate[];
    readonly unloadedBreakdown: ContextPackDocBreakdownItem[];
    readonly unloadedOmittedCount: number;
  }> {
    const {
      principal,
      pack,
      allSpaces,
      budgetTokens,
      pinnedCandidates,
      pinnedSet,
      summaryOnlySet,
      excludedSet,
      savedViewDocIds,
      candidateSpaceIds,
      effectiveAllowedKinds,
      ruleTags,
      cutoffIso,
      summaryEmpty,
    } = params;

    const headerText = [
      `# Context Pack: ${pack.name}`,
      `URI: inkade://pack/${pack.slug}`,
      ...(pack.description ? [pack.description] : []),
      "",
    ].join("\n");
    let usedTokens = countBpeTokens(headerText);

    const accountCandidateTokens = (doc: DocumentRecord, bodyText: string): boolean => {
      const sectionHeader = formatContextSectionHeader(doc);
      const sectionHeaderTokens = countBpeTokens(sectionHeader);
      const remaining = budgetTokens - usedTokens;
      if (remaining <= sectionHeaderTokens + 24) {
        return false;
      }
      const cleanBody = bodyText.trim();
      const bodyBudget = remaining - sectionHeaderTokens - 2;
      const rawBodyTokens = countBpeTokens(cleanBody);
      if (rawBodyTokens > bodyBudget) {
        usedTokens = budgetTokens;
        return true;
      }
      usedTokens += countBpeTokens(`${sectionHeader}${cleanBody}\n\n`);
      return true;
    };

    for (const candidate of pinnedCandidates) {
      if (!candidate.excluded) {
        accountCandidateTokens(candidate.doc, candidate.bodyText);
      }
    }

    const lazyCandidates: AssembleContextPackCandidate[] = [];
    const unloadedBreakdown: ContextPackDocBreakdownItem[] = [];
    let skippedMatchingCount = 0;
    let consecutiveSkips = 0;
    let scanTruncated = false;

    if (!summaryEmpty) {
      for await (const batch of iterateDocumentSummaryBatches(
        this.deps.documentRepo,
        principal.workspaceId,
        {
          ...(candidateSpaceIds !== undefined ? { spaceIds: candidateSpaceIds } : {}),
          ...(effectiveAllowedKinds !== undefined ? { allowedKinds: effectiveAllowedKinds } : {}),
          ...(ruleTags.length > 0 ? { tags: ruleTags } : {}),
          ...(principal.scope.tagAllowlist !== undefined
            ? { tagAllowlist: principal.scope.tagAllowlist }
            : {}),
          includeTrashed: false,
          includeSystem: pack.rules.excludeSystem === false,
          onTruncated: () => {
            scanTruncated = true;
          },
        },
      )) {
        for (const summary of batch) {
          if (pinnedSet.has(summary.id)) continue;
          if (summary.trashedAt !== null) continue;
          if (pack.rules.excludeSystem !== false && isSystemInternalDocument(summary)) continue;
          if (savedViewDocIds !== null && !savedViewDocIds.has(summary.id)) continue;
          if (cutoffIso && summary.updatedAt < cutoffIso) continue;
          if (
            !evaluateScopeAccess(
              principal.scope,
              "read",
              { spaceId: summary.spaceId, kind: summary.kind, tags: summary.tags },
              allSpaces,
            ).allowed
          ) {
            continue;
          }

          if (excludedSet.has(summary.id)) {
            unloadedBreakdown.push({
              docId: summary.id,
              title: summary.title,
              kind: summary.kind,
              spaceId: summary.spaceId,
              tokens: 0,
              trustTier: deriveDocumentTrustTier(summary),
              inclusionReason: "excluded",
              status: "excluded",
            });
            continue;
          }

          if (budgetTokens - usedTokens <= 48 || consecutiveSkips >= 4) {
            skippedMatchingCount += 1;
            if (unloadedBreakdown.length < 40) {
              unloadedBreakdown.push({
                docId: summary.id,
                title: summary.title,
                kind: summary.kind,
                spaceId: summary.spaceId,
                tokens: 0,
                trustTier: deriveDocumentTrustTier(summary),
                inclusionReason: "truncated_budget",
                status: "truncated",
              });
            }
            continue;
          }

          const fullDoc = await this.deps.documentRepo.getDocumentById(
            principal.workspaceId,
            summary.id,
          );
          if (!fullDoc || fullDoc.trashedAt !== null) continue;
          const isSummaryOnly = summaryOnlySet.has(fullDoc.id);
          const bodyText = await this.buildCandidateBody(
            principal.workspaceId,
            fullDoc,
            isSummaryOnly,
          );
          lazyCandidates.push({
            doc: fullDoc,
            bodyText,
            explicitPinned: false,
            summaryOnly: isSummaryOnly,
          });
          if (accountCandidateTokens(fullDoc, bodyText)) {
            consecutiveSkips = 0;
          } else {
            consecutiveSkips += 1;
          }
        }
      }
    }

    return {
      lazyCandidates,
      unloadedBreakdown,
      unloadedOmittedCount: skippedMatchingCount + (scanTruncated ? 1 : 0),
    };
  }

  async getConnectStatus(
    principal: Principal,
    requestOrigin: string,
  ): Promise<ConnectPingStatus & { readonly scopeSummary: ReturnType<typeof summarizeEffectiveScope> }> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.spaceRepo,
      principal.workspaceId,
    );
    const scopeSummary = summarizeEffectiveScope(principal.scope, allSpaces);
    const packs = await this.listPacks(principal);

    let activeTokensCount = 0;
    let recentMcpCalls: ConnectPingStatus["recentMcpCalls"] = [];

    const isAdmin = isUnrestrictedAdmin(principal);

    if (isAdmin) {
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
