import {
  DEFAULT_WORKSPACE_STORAGE_QUOTA_BYTES,
  evaluateScopeAccess,
  formatLocalIsoDate,
  resolveAllowedSpaceIds,
  shiftLocalCalendarDate,
  type DocumentId,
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
import { getAllWorkspaceSpaces, iterateDocumentSummaryBatches } from "./scope-guard.ts";

export function buildRecentDateKeys(
  days = 90,
  now: Date = new Date(),
  timeZone?: string,
): string[] {
  if (timeZone) {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(now);
    const year = Number(parts.find((p) => p.type === "year")?.value);
    const month = Number(parts.find((p) => p.type === "month")?.value);
    const day = Number(parts.find((p) => p.type === "day")?.value);
    const anchorUtc = Date.UTC(year, month - 1, day);
    const result: string[] = [];
    for (let i = days - 1; i >= 0; i--) {
      result.push(new Date(anchorUtc - i * 86_400_000).toISOString().slice(0, 10));
    }
    return result;
  }
  const result: string[] = [];
  for (let i = days - 1; i >= 0; i--) {
    result.push(formatLocalIsoDate(shiftLocalCalendarDate(now, -i)));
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

  async getSummary(
    principal: Principal,
    now: Date = new Date(),
    timeZone?: string,
  ): Promise<WorkspaceSummary> {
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

    const dateKeys = buildRecentDateKeys(90, now, timeZone);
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
    const visibleDocIds = new Set<DocumentId>();
    if (!filter.isEmpty) {
      for await (const batch of iterateDocumentSummaryBatches(
        this.repos.documentRepo,
        principal.workspaceId,
        {
          spaceIds: filter.spaceIds,
          allowedKinds: filter.allowedKinds,
          tagAllowlist: filter.tagAllowlist,
          includeTrashed: true,
        },
      )) {
        for (const doc of batch) {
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
      }
    }

    return this.repos.storageStatsRepo.getStorageBuckets(principal.workspaceId, {
      visibleDocumentIds: visibleDocIds,
      quotaLimitBytes,
    });
  }
}
