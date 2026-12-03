import {
  DEFAULT_WORKSPACE_STORAGE_QUOTA_BYTES,
  evaluateScopeAccess,
  formatUtcIsoDate,
  InkadeError,
  resolveAllowedSpaceIds,
  type AwaySummaryItem,
  type AwaySummaryQuery,
  type AwaySummaryResponse,
  type DocumentId,
  type DocumentSummary,
  type Space,
  type StorageBucketsResponse,
  type WorkspaceSummary,
} from "@inkade/core";
import {
  DEFAULT_SPACE_IDS,
  type BriefingRepo,
  type DocumentRepo,
  type SpaceRepo,
  type StorageStatsRepo,
  type ThreadBindingRepo,
  type WorkspaceSummaryDocRow,
} from "@inkade/db";
import type { Principal } from "../types.ts";
import { getAllWorkspaceSpaces } from "./scope-guard.ts";

function buildRecentDateKeys(days = 90): string[] {
  const result: string[] = [];
  const today = new Date();
  const baseUtc = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  for (let i = days - 1; i >= 0; i--) {
    result.push(formatUtcIsoDate(new Date(baseUtc - i * 86_400_000)));
  }
  return result;
}

function buildScopeFilter(principal: Principal, allSpaces: readonly Space[]) {
  const allowedSpaces = resolveAllowedSpaceIds(principal.scope, allSpaces);
  const spaceIds = allowedSpaces === "*" ? undefined : [...allowedSpaces];
  const allowedKinds = principal.scope.allowedKinds;
  const tagAllowlist = principal.scope.tagAllowlist;
  const isEmpty =
    (spaceIds !== undefined && spaceIds.length === 0) ||
    (allowedKinds !== undefined && allowedKinds.length === 0);
  return { spaceIds, allowedKinds, tagAllowlist, isEmpty };
}

export interface WorkspaceStatsServiceRepos {
  readonly documentRepo: DocumentRepo;
  readonly threadBindingRepo: ThreadBindingRepo;
  readonly briefingRepo: BriefingRepo;
  readonly storageStatsRepo: StorageStatsRepo;
  readonly spaceRepo: SpaceRepo;
}

export class WorkspaceStatsService {
  constructor(private readonly repos: WorkspaceStatsServiceRepos) {}

  async getSummary(principal: Principal): Promise<WorkspaceSummary> {
    const allSpaces = await getAllWorkspaceSpaces(this.repos.spaceRepo, principal.workspaceId);
    const filter = buildScopeFilter(principal, allSpaces);
    const [summaryDocs, attentionItems] = filter.isEmpty
      ? ([[] as readonly WorkspaceSummaryDocRow[], []] as const)
      : await Promise.all([
          this.repos.storageStatsRepo.getWorkspaceSummaryDocuments(principal.workspaceId, {
            spaceIds: filter.spaceIds,
            allowedKinds: filter.allowedKinds,
            tagAllowlist: filter.tagAllowlist,
          }),
          this.repos.storageStatsRepo.getWorkspaceAttentionItems(principal.workspaceId),
        ]);

    const visibleDocs = summaryDocs.filter(
      (doc) =>
        evaluateScopeAccess(
          principal.scope,
          "read",
          { spaceId: doc.spaceId, kind: doc.kind, tags: doc.tags },
          allSpaces,
        ).allowed,
    );
    const visibleDocMap = new Map(visibleDocs.map((d) => [d.id, d]));

    const visibleActiveSpaces = allSpaces.filter(
      (s) =>
        s.archivedAt === null &&
        evaluateScopeAccess(
          principal.scope,
          "read",
          { spaceId: s.id, resourceType: "space" },
          allSpaces,
        ).allowed,
    );

    const countBySpace = new Map<string, number>();
    const tagCounts = new Map<string, number>();
    const dailyDocByDate = new Map<string, WorkspaceSummaryDocRow>();
    let unreadDigestDocsCount = 0;

    for (const doc of visibleDocs) {
      countBySpace.set(doc.spaceId, (countBySpace.get(doc.spaceId) ?? 0) + 1);
      for (const tag of doc.tags) {
        tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
      }
      if (doc.kind === "outline" && doc.dailyDate) {
        dailyDocByDate.set(doc.dailyDate, doc);
      }
      if (doc.unreadAgentUpdate) {
        unreadDigestDocsCount++;
      }
    }

    const inboxSpace =
      visibleActiveSpaces.find((s) => s.id === DEFAULT_SPACE_IDS.inbox) ??
      visibleActiveSpaces.find((s) => s.slug === "inbox");
    const inboxCount = inboxSpace ? (countBySpace.get(inboxSpace.id) ?? 0) : 0;

    let attentionThreadsCount = 0;
    let runningThreadsCount = 0;
    let failedThreadsCount = 0;
    let waitingThreadsCount = 0;
    let failedBriefingsCount = 0;

    for (const item of attentionItems) {
      if (item.itemType === "binding") {
        if (!item.documentId || !visibleDocMap.has(item.documentId)) continue;
        if (item.status === "running" || item.status === "queued") {
          runningThreadsCount++;
        }
        if (item.status === "failed") {
          failedThreadsCount++;
        }
        if (item.status === "waiting_input" || item.hasPendingApproval) {
          waitingThreadsCount++;
        }
        if (
          item.status === "waiting_input" ||
          item.status === "failed" ||
          item.hasPendingApproval ||
          item.unreadResult
        ) {
          attentionThreadsCount++;
        }
        continue;
      }

      if (item.documentId && !visibleDocMap.has(item.documentId)) continue;
      failedBriefingsCount++;
    }

    const dateKeys = buildRecentDateKeys(90);
    const dailyActivity = dateKeys.map((date) => {
      const doc = dailyDocByDate.get(date);
      if (!doc) {
        return {
          date,
          documentId: null,
          nodeCount: 0,
          openTaskCount: 0,
          completedTaskCount: 0,
        };
      }
      return {
        date,
        documentId: doc.id,
        nodeCount: doc.nodeCount,
        openTaskCount: doc.openTaskCount,
        completedTaskCount: doc.completedTaskCount,
      };
    });

    const tags = [...tagCounts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([tag, count]) => ({ tag, count }));

    return {
      spaces: visibleActiveSpaces.map((s) => ({
        spaceId: s.id,
        slug: s.slug,
        name: s.name,
        activeCount: countBySpace.get(s.id) ?? 0,
      })),
      inboxCount,
      attentionThreadsCount,
      runningThreadsCount,
      failedThreadsCount,
      waitingThreadsCount,
      unreadDigestDocsCount,
      failedBriefingsCount,
      tags,
      dailyActivity,
    };
  }

  async getAwaySummary(
    principal: Principal,
    query: AwaySummaryQuery = {},
  ): Promise<AwaySummaryResponse> {
    const nowMs = Date.now();
    const hasExplicitSince = typeof query.since === "string" && query.since.trim().length > 0;
    const sinceIso = hasExplicitSince
      ? query.since!.trim()
      : new Date(nowMs - 24 * 60 * 60 * 1000).toISOString();
    const sinceMs = Date.parse(sinceIso);
    if (!Number.isFinite(sinceMs)) {
      throw new InkadeError("VALIDATION_ERROR", `Invalid "since" timestamp: "${sinceIso}"`);
    }

    const allSpaces = await getAllWorkspaceSpaces(this.repos.spaceRepo, principal.workspaceId);
    const filter = buildScopeFilter(principal, allSpaces);
    const [allDocs, allBindings] = await Promise.all([
      filter.isEmpty
        ? Promise.resolve([] as readonly DocumentSummary[])
        : this.repos.documentRepo.listDocumentSummaries(principal.workspaceId, {
            spaceIds: filter.spaceIds,
            allowedKinds: filter.allowedKinds,
            tagAllowlist: filter.tagAllowlist,
            includeTrashed: false,
            limit: null,
          }),
      this.repos.threadBindingRepo.listThreadBindings(principal.workspaceId),
    ]);

    const visibleDocs = allDocs.filter(
      (doc) =>
        evaluateScopeAccess(
          principal.scope,
          "read",
          { spaceId: doc.spaceId, kind: doc.kind, tags: doc.tags },
          allSpaces,
        ).allowed,
    );
    const visibleDocMap = new Map(visibleDocs.map((d) => [d.id, d]));

    const needsDecision: AwaySummaryItem[] = [];
    const failed: AwaySummaryItem[] = [];
    const completed: AwaySummaryItem[] = [];
    const unreadDocuments: AwaySummaryItem[] = [];

    for (const binding of allBindings) {
      const doc = visibleDocMap.get(binding.documentId);
      if (!doc) continue;

      const updatedTs = Math.max(
        Date.parse(binding.lastSyncedAt) || 0,
        Date.parse(binding.createdAt) || 0,
      );
      const isSince = updatedTs >= sinceMs;

      const hasPendingDecision =
        binding.status === "waiting_input" ||
        (binding.pendingApproval != null && !binding.pendingApproval.decision);

      if (hasPendingDecision) {
        if (!hasExplicitSince || isSince) {
          needsDecision.push({
            id: `binding:${binding.id}`,
            category: "needs_decision",
            documentId: doc.id,
            documentTitle: doc.title,
            documentKind: doc.kind,
            spaceId: doc.spaceId,
            bindingId: binding.id,
            title: binding.pendingApproval?.action ?? binding.title,
            summary: binding.lastSummary,
            status: binding.status,
            updatedAt: binding.lastSyncedAt,
          });
        }
        continue;
      }

      if (binding.status === "failed") {
        if (hasExplicitSince ? isSince : binding.unreadResult || isSince) {
          failed.push({
            id: `binding:${binding.id}`,
            category: "failed",
            documentId: doc.id,
            documentTitle: doc.title,
            documentKind: doc.kind,
            spaceId: doc.spaceId,
            bindingId: binding.id,
            title: binding.title,
            summary: binding.lastSummary,
            status: binding.status,
            updatedAt: binding.lastSyncedAt,
          });
        }
        continue;
      }

      if (binding.status === "completed") {
        if (hasExplicitSince ? isSince : binding.unreadResult || isSince) {
          completed.push({
            id: `binding:${binding.id}`,
            category: "completed",
            documentId: doc.id,
            documentTitle: doc.title,
            documentKind: doc.kind,
            spaceId: doc.spaceId,
            bindingId: binding.id,
            title: binding.title,
            summary: binding.lastSummary,
            status: binding.status,
            updatedAt: binding.lastSyncedAt,
          });
        }
      }
    }

    for (const doc of visibleDocs) {
      if (!doc.unreadAgentUpdate) continue;
      const docTs = Date.parse(doc.updatedAt) || 0;
      if (hasExplicitSince ? docTs >= sinceMs : true) {
        unreadDocuments.push({
          id: `doc:${doc.id}`,
          category: "unread_document",
          documentId: doc.id,
          documentTitle: doc.title,
          documentKind: doc.kind,
          spaceId: doc.spaceId,
          bindingId: null,
          title: doc.title,
          summary: doc.excerpt || null,
          updatedAt: doc.updatedAt,
        });
      }
    }

    const byNewest = (a: AwaySummaryItem, b: AwaySummaryItem) =>
      b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id);
    needsDecision.sort(byNewest);
    failed.sort(byNewest);
    completed.sort(byNewest);
    unreadDocuments.sort(byNewest);

    const items = [...needsDecision, ...failed, ...completed, ...unreadDocuments];
    return {
      since: sinceIso,
      generatedAt: new Date(nowMs).toISOString(),
      elapsedMs: Math.max(0, nowMs - sinceMs),
      totalCount: items.length,
      counts: {
        needsDecision: needsDecision.length,
        failed: failed.length,
        completed: completed.length,
        unreadDocuments: unreadDocuments.length,
      },
      items,
    };
  }

  async getStorageBuckets(principal: Principal): Promise<StorageBucketsResponse> {
    const quotaRaw = process.env.INKADE_STORAGE_QUOTA_BYTES;
    const parsedQuota = quotaRaw ? Number(quotaRaw) : Number.NaN;
    const quotaLimitBytes =
      Number.isFinite(parsedQuota) && parsedQuota > 0
        ? Math.floor(parsedQuota)
        : DEFAULT_WORKSPACE_STORAGE_QUOTA_BYTES;

    const isUnrestrictedAdmin =
      principal.scope.permission === "admin" &&
      principal.scope.spaceIds === "*" &&
      !principal.scope.allowedKinds &&
      (!principal.scope.tagAllowlist || principal.scope.tagAllowlist.length === 0);

    if (isUnrestrictedAdmin) {
      return this.repos.storageStatsRepo.getStorageBuckets(principal.workspaceId, {
        visibleDocumentIds: "*",
        quotaLimitBytes,
      });
    }

    const allSpaces = await getAllWorkspaceSpaces(this.repos.spaceRepo, principal.workspaceId);
    const filter = buildScopeFilter(principal, allSpaces);
    const allDocs = filter.isEmpty
      ? []
      : await this.repos.documentRepo.listDocumentSummaries(principal.workspaceId, {
          spaceIds: filter.spaceIds,
          allowedKinds: filter.allowedKinds,
          tagAllowlist: filter.tagAllowlist,
          includeTrashed: true,
          limit: null,
        });

    const visibleDocIds = new Set<DocumentId>();
    for (const doc of allDocs) {
      if (
        evaluateScopeAccess(
          principal.scope,
          "read",
          { spaceId: doc.spaceId, kind: doc.kind, tags: doc.tags },
          allSpaces,
        ).allowed
      ) {
        visibleDocIds.add(doc.id);
      }
    }

    return this.repos.storageStatsRepo.getStorageBuckets(principal.workspaceId, {
      visibleDocumentIds: visibleDocIds,
      quotaLimitBytes,
    });
  }
}
