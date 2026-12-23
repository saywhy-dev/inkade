import {
  ADE_THREAD_STATUSES,
  CORE_ENTITY_TYPES,
  DEFAULT_WORKSPACE_STORAGE_QUOTA_BYTES,
  DOCUMENT_KINDS,
  evaluateScopeAccess,
  formatLocalIsoDate,
  shiftLocalCalendarDate,
  type DocumentId,
  type StorageBucketsResponse,
  type WorkspaceSummary,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import { resolveFallbackSpace } from "../lib/default-space-resolver.ts";
import type { Principal } from "../types.ts";
import {
  buildEntityScopePushdown,
  buildScopeFilter,
  getAllWorkspaceSpaces,
  isUnrestrictedAdmin as checkUnrestrictedAdmin,
  iterateDocumentSummaryBatches,
} from "./scope-guard.ts";

/** One summary-document row, taken from the kernel store so no mirrored port type is needed. */
type WorkspaceSummaryDocRow = Awaited<
  ReturnType<InkadeDbKernel["syncAudit"]["getWorkspaceSummaryDocuments"]>
>[number];

/** Non-secret runtime topology inputs injected by the app composition root. */
export interface WorkspaceRuntimeInfo {
  readonly blobDriver: "local" | "s3";
  readonly blobBucket?: string | undefined;
  readonly workerMode: "embedded" | "remote";
}

const DEFAULT_RUNTIME_INFO: WorkspaceRuntimeInfo = {
  blobDriver: "local",
  workerMode: "embedded",
};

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

export class WorkspaceStatsService {
  constructor(
    private readonly kernel: InkadeDbKernel,
    private readonly runtimeInfo: WorkspaceRuntimeInfo = DEFAULT_RUNTIME_INFO,
  ) {}

  async getSummary(
    principal: Principal,
    now: Date = new Date(),
    timeZone?: string,
  ): Promise<WorkspaceSummary> {
    const allSpaces = await getAllWorkspaceSpaces(this.kernel, principal.workspaceId);
    const filter = buildScopeFilter(principal, allSpaces);
    const docPushdown = buildEntityScopePushdown(principal, allSpaces, "document");
    const taskPushdown = buildEntityScopePushdown(principal, allSpaces, "task");
    const [summaryDocs, attentionItems, openTaskCount] = filter.isEmpty
      ? ([[] as readonly WorkspaceSummaryDocRow[], [], 0] as const)
      : await Promise.all([
          docPushdown.isEmpty
            ? Promise.resolve([] as readonly WorkspaceSummaryDocRow[])
            : this.kernel.syncAudit.getWorkspaceSummaryDocuments(principal.workspaceId, {
                spaceIds: docPushdown.filter.spaceIds,
                allowedEntityTypes: docPushdown.filter.allowedEntityTypes,
                tagAllowlist: docPushdown.filter.tagAllowlist,
                allowedTrustTiers: docPushdown.filter.allowedTrustTiers,
              }),
          this.kernel.syncAudit.getWorkspaceAttentionItems(principal.workspaceId),
          taskPushdown.isEmpty
            ? Promise.resolve(0)
            : this.kernel.syncAudit.countOpenTasksByWorkspace(principal.workspaceId, {
                spaceIds: taskPushdown.filter.spaceIds,
                tagAllowlist: taskPushdown.filter.tagAllowlist,
                allowedTrustTiers: taskPushdown.filter.allowedTrustTiers,
              }),
        ]);

    const visibleDocs = summaryDocs.filter(
      (doc) =>
        evaluateScopeAccess(
          principal.scope,
          "read",
          { entityType: CORE_ENTITY_TYPES.byKey.Document, spaceId: doc.spaceId, tags: doc.tags, trustTier: doc.trustTier },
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
          { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: s.id },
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
      if (doc.kind === DOCUMENT_KINDS.byKey.Outline && doc.dailyDate) {
        dailyDocByDate.set(doc.dailyDate, doc);
      }
      if (doc.unreadAgentUpdate) {
        unreadDigestDocsCount++;
      }
    }

    const inboxSpace = resolveFallbackSpace(visibleActiveSpaces, {
      preferredPresets: ["inbox"],
      allowFirstActiveFallback: false,
    });
    const inboxCount = inboxSpace ? (countBySpace.get(inboxSpace.id) ?? 0) : 0;

    let attentionThreadsCount = 0;
    let runningThreadsCount = 0;
    let failedThreadsCount = 0;
    let waitingThreadsCount = 0;
    let failedBriefingsCount = 0;

    for (const item of attentionItems) {
      const targetVisible =
        !item.target ||
        (item.target.entityType === CORE_ENTITY_TYPES.byKey.Document
          ? visibleDocMap.has(item.target.entityId as DocumentId)
          : evaluateScopeAccess(
              principal.scope,
              "read",
              {
                entityType:
                  item.target.entityType === CORE_ENTITY_TYPES.byKey.OutlineNode ? "document" : item.target.entityType,
                spaceId: null,
              },
              allSpaces,
            ).allowed);
      if (item.itemType === "binding") {
        if (!item.target || !targetVisible) continue;
        if (
          item.status === ADE_THREAD_STATUSES.byKey.Running ||
          item.status === ADE_THREAD_STATUSES.byKey.Queued
        ) {
          runningThreadsCount++;
        }
        if (item.status === ADE_THREAD_STATUSES.byKey.Failed) {
          failedThreadsCount++;
        }
        if (
          item.status === ADE_THREAD_STATUSES.byKey.WaitingInput ||
          item.hasPendingApproval
        ) {
          waitingThreadsCount++;
        }
        if (
          item.status === ADE_THREAD_STATUSES.byKey.WaitingInput ||
          item.status === ADE_THREAD_STATUSES.byKey.Failed ||
          item.hasPendingApproval ||
          item.unreadResult
        ) {
          attentionThreadsCount++;
        }
        continue;
      }

      if (item.target && !targetVisible) continue;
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
        openTaskCount: 0,
        completedTaskCount: 0,
      };
    });

    const tags = [...tagCounts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([tag, count]) => ({ tag, count }));

    const pinnedDocuments = visibleDocs
      .filter((doc) => doc.pinned)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id))
      .map((doc) => ({
        id: doc.id,
        spaceId: doc.spaceId,
        kind: doc.kind,
        title: doc.title,
      }));

    return {
      spaces: visibleActiveSpaces.map((s) => ({
        spaceId: s.id,
        slug: s.slug,
        name: s.name,
        activeCount: countBySpace.get(s.id) ?? 0,
      })),
      pinnedDocuments,
      inboxCount,
      openTaskCount,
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

    const isUnrestrictedAdmin = checkUnrestrictedAdmin(principal);

    if (isUnrestrictedAdmin) {
      const [buckets, ftsCounts, workerCounts] = await Promise.all([
        this.kernel.syncAudit.getStorageBuckets(principal.workspaceId, {
          visibleDocumentIds: "*",
          quotaLimitBytes,
        }),
        this.kernel.searchRag.getPendingIndexJobStatusCounts(principal.workspaceId),
        this.kernel.workerJobs.getWorkerJobStatusCounts(principal.workspaceId),
      ]);
      const { blobDriver, blobBucket, workerMode } = this.runtimeInfo;
      return {
        ...buckets,
        runtimeTopology: {
          blobDriver,
          ...(blobDriver === "s3" && blobBucket !== undefined ? { blobBucket } : {}),
          workerMode,
          pendingFtsJobs: ftsCounts.pending,
          failedFtsJobs: ftsCounts.failed,
          pendingWorkerJobs: workerCounts.pending,
          leasedWorkerJobs: workerCounts.leased,
          failedWorkerJobs: workerCounts.failed,
        },
      };
    }

    const allSpaces = await getAllWorkspaceSpaces(this.kernel, principal.workspaceId);
    const filter = buildEntityScopePushdown(principal, allSpaces, "document");
    const visibleDocIds = new Set<DocumentId>();
    if (!filter.isEmpty) {
      for await (const batch of iterateDocumentSummaryBatches(
        this.kernel.proseTree,
        principal.workspaceId,
        {
          spaceIds: filter.filter.spaceIds,
          allowedEntityTypes: filter.filter.allowedEntityTypes,
          allowedTrustTiers: filter.filter.allowedTrustTiers,
          tagAllowlist: filter.filter.tagAllowlist,
          includeTrashed: true,
        },
      )) {
        for (const doc of batch) {
          if (
            evaluateScopeAccess(
              principal.scope,
              "read",
              { entityType: CORE_ENTITY_TYPES.byKey.Document, spaceId: doc.spaceId, tags: doc.tags, trustTier: doc.trustTier },
              allSpaces,
            ).allowed
          ) {
            visibleDocIds.add(doc.id);
          }
        }
      }
    }

    return this.kernel.syncAudit.getStorageBuckets(principal.workspaceId, {
      visibleDocumentIds: visibleDocIds,
      quotaLimitBytes,
    });
  }
}
