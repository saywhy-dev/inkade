import {
  detectBindingConflicts,
  getDocumentInboxSnoozedUntil,
  isDocumentInboxUnread,
  isInboxEligibleDocument,
  isInboxSnoozeActive,
  isSystemInternalDocument,
  projectInboxDocuments,
  type AdeThreadBinding,
  type AgentBriefingRunRecord,
  type DocumentSummary,
  type SpaceId,
  type ThreadBindingId,
} from "@inkade/core";
import { getBindingDocumentId, getConflictDocumentId } from "./inbox-binding-helpers.ts";
import type {
  BindingAttentionItem,
  InboxBatchDigestMetadata,
  UnifiedInboxEntry,
} from "./inbox-engine.ts";

const ATTENTION_STALLED_MS = 45 * 60 * 1000;
const ATTENTION_STUCK_MS = 2 * 60 * 60 * 1000;
const ATTENTION_QUIET_MS = 7 * 24 * 60 * 60 * 1000;

export function deriveBindingAttention(
  bindings: readonly AdeThreadBinding[],
  nowMs: number = Date.now(),
): readonly BindingAttentionItem[] {
  const items: BindingAttentionItem[] = [];
  for (const binding of bindings) {
    if (
      binding.status === "completed" ||
      binding.status === "archived" ||
      binding.status === "failed" ||
      binding.pendingApproval
    ) {
      continue;
    }
    const lastActiveMs = Date.parse(binding.runningSince ?? binding.lastSyncedAt ?? binding.createdAt);
    if (!Number.isFinite(lastActiveMs)) continue;
    const idleMs = nowMs - lastActiveMs;
    if (binding.status === "running" && idleMs >= ATTENTION_STALLED_MS) {
      items.push({ binding, reason: "stalled" });
    } else if (binding.status === "waiting_input" && idleMs >= ATTENTION_STUCK_MS) {
      items.push({ binding, reason: "stuck" });
    } else if (idleMs >= ATTENTION_QUIET_MS) {
      items.push({ binding, reason: "quiet" });
    }
  }
  return items;
}

export interface CollectorContext {
  readonly docsById: ReadonlyMap<string, DocumentSummary>;
  readonly nowMs: number;
  readonly recentApprovalIds?: ReadonlySet<ThreadBindingId | string> | undefined;
  readonly bindingSnoozeMap?: Readonly<Record<string, string>> | undefined;
  readonly bindingUnreadMap?: Readonly<Record<string, boolean>> | undefined;
  readonly docLatestBatchMap?: Readonly<Record<string, InboxBatchDigestMetadata>> | undefined;
  readonly pushEntry: (entry: UnifiedInboxEntry) => void;
}

function resolveNonDocSnooze(
  entryId: string,
  bindingId: string | null,
  map: Readonly<Record<string, string>> | undefined,
  nowMs: number,
): string | null {
  if (!map) return null;
  const candidate = map[entryId] ?? (bindingId ? map[bindingId] : undefined) ?? null;
  return isInboxSnoozeActive(candidate, nowMs) ? candidate : null;
}

function resolveUnreadOverride(
  entryId: string,
  bindingId: string | null,
  map: Readonly<Record<string, boolean>> | undefined,
  fallback: boolean,
): boolean {
  if (!map) return fallback;
  if (entryId in map) return Boolean(map[entryId]);
  if (bindingId && bindingId in map) return Boolean(map[bindingId]);
  return fallback;
}

export function collectBindingExceptions(
  bindings: readonly AdeThreadBinding[],
  ctx: CollectorContext,
): void {
  const claimedBindingIds = new Set<string>();

  for (const binding of bindings) {
    const isTerminalStatus =
      binding.status === "failed" || binding.status === "completed" || binding.status === "archived";
    if (
      binding.pendingApproval &&
      ((binding.status === "waiting_input" && !binding.pendingApproval.decision) ||
        (!isTerminalStatus && Boolean(ctx.recentApprovalIds?.has(binding.id))))
    ) {
      const bindingDocId = getBindingDocumentId(binding);
      const targetDoc = bindingDocId ? ctx.docsById.get(bindingDocId) : undefined;
      const targetTitle = targetDoc?.title || binding.targetTitle || undefined;
      claimedBindingIds.add(binding.id);
      const id = `apr:${binding.id}`;
      ctx.pushEntry({
        id,
        kind: "blocking_question",
        bucket: "exceptions",
        priority: 0,
        sortAt: binding.lastSyncedAt || binding.createdAt,
        title: binding.pendingApproval.question || binding.pendingApproval.action || binding.title,
        subtitle:
          binding.pendingApproval.context || targetTitle || binding.title || binding.externalThreadId,
        unread: resolveUnreadOverride(id, binding.id, ctx.bindingUnreadMap, binding.unreadResult),
        snoozedUntil: resolveNonDocSnooze(id, binding.id, ctx.bindingSnoozeMap, ctx.nowMs),
        binding,
      });
    }
  }

  for (const conflict of detectBindingConflicts(bindings)) {
    for (const conflictBinding of conflict.bindings) claimedBindingIds.add(conflictBinding.id);
    const conflictDocId = getConflictDocumentId(conflict);
    const targetDoc = conflictDocId ? ctx.docsById.get(conflictDocId) : undefined;
    const bindingTitle = conflict.bindings.find((b) => b.targetTitle?.trim())?.targetTitle?.trim();
    const latestAt = conflict.bindings.reduce((max, b) => (b.lastSyncedAt > max ? b.lastSyncedAt : max), "");
    const id = `cfl:${conflict.entityKey}:${conflict.nodeId ?? conflict.scope}`;
    ctx.pushEntry({
      id,
      kind: "conflict",
      bucket: "exceptions",
      priority: 1,
      sortAt: latestAt || new Date(0).toISOString(),
      title: targetDoc?.title || bindingTitle || conflict.target.entityId,
      subtitle: conflict.reason,
      unread: resolveUnreadOverride(
        id,
        null,
        ctx.bindingUnreadMap,
        conflict.bindings.some((binding) => binding.unreadResult),
      ),
      snoozedUntil: resolveNonDocSnooze(id, null, ctx.bindingSnoozeMap, ctx.nowMs),
      conflict,
    });
  }

  collectTerminalAndAttentionBindings(bindings, claimedBindingIds, ctx);
}

function collectTerminalAndAttentionBindings(
  bindings: readonly AdeThreadBinding[],
  claimedBindingIds: Set<string>,
  ctx: CollectorContext,
): void {
  for (const binding of bindings) {
    if (binding.status !== "failed" || claimedBindingIds.has(binding.id)) continue;
    claimedBindingIds.add(binding.id);
    const bindingDocId = getBindingDocumentId(binding);
    const targetDoc = bindingDocId ? ctx.docsById.get(bindingDocId) : undefined;
    const targetTitle = targetDoc?.title || binding.targetTitle || undefined;
    const id = `fail:${binding.id}`;
    ctx.pushEntry({
      id,
      kind: "failed",
      bucket: "exceptions",
      priority: 2,
      sortAt: binding.lastSyncedAt || binding.createdAt,
      title: binding.title || targetTitle || binding.externalThreadId,
      subtitle: binding.lastSummary || targetTitle || binding.adeKind,
      unread: resolveUnreadOverride(id, binding.id, ctx.bindingUnreadMap, binding.unreadResult),
      snoozedUntil: resolveNonDocSnooze(id, binding.id, ctx.bindingSnoozeMap, ctx.nowMs),
      binding,
    });
  }

  for (const binding of bindings) {
    if (binding.status !== "completed" || !binding.unreadResult || claimedBindingIds.has(binding.id)) {
      continue;
    }
    claimedBindingIds.add(binding.id);
    const bindingDocId = getBindingDocumentId(binding);
    const targetDoc = bindingDocId ? ctx.docsById.get(bindingDocId) : undefined;
    const targetTitle = targetDoc?.title || binding.targetTitle || undefined;
    const batch = bindingDocId ? ctx.docLatestBatchMap?.[bindingDocId] : undefined;
    const evidence =
      batch && batch.createdAt >= binding.createdAt
        ? { batchId: batch.batchId, summary: batch.summary ?? null, at: batch.createdAt }
        : null;
    const id = `done:${binding.id}`;
    ctx.pushEntry({
      id,
      kind: "completed",
      bucket: "exceptions",
      priority: 3,
      sortAt: binding.lastSyncedAt || binding.createdAt,
      title: binding.title || targetTitle || binding.externalThreadId,
      subtitle: binding.lastSummary || targetTitle || binding.adeKind,
      unread: resolveUnreadOverride(id, binding.id, ctx.bindingUnreadMap, binding.unreadResult),
      snoozedUntil: resolveNonDocSnooze(id, binding.id, ctx.bindingSnoozeMap, ctx.nowMs),
      binding,
      evidence,
    });
  }

  for (const item of deriveBindingAttention(bindings, ctx.nowMs)) {
    if (claimedBindingIds.has(item.binding.id)) continue;
    const binding = item.binding;
    const bindingDocId = getBindingDocumentId(binding);
    const targetDoc = bindingDocId ? ctx.docsById.get(bindingDocId) : undefined;
    const targetTitle = targetDoc?.title || binding.targetTitle || undefined;
    const id = `att:${binding.id}`;
    ctx.pushEntry({
      id,
      kind: "attention",
      bucket: "exceptions",
      priority: 3,
      sortAt: binding.lastSyncedAt || binding.createdAt,
      title: binding.title || targetTitle || binding.externalThreadId,
      subtitle: targetTitle || binding.adeKind,
      unread: resolveUnreadOverride(id, binding.id, ctx.bindingUnreadMap, binding.unreadResult),
      snoozedUntil: resolveNonDocSnooze(id, binding.id, ctx.bindingSnoozeMap, ctx.nowMs),
      binding,
      attentionReason: item.reason,
    });
  }
}

export function collectBriefingRuns(
  briefingRuns: readonly AgentBriefingRunRecord[],
  ctx: CollectorContext,
): Map<string, InboxBatchDigestMetadata> {
  const succeededBriefingBatchByDoc = new Map<string, InboxBatchDigestMetadata>();
  for (const run of briefingRuns) {
    if (run.status === "failed" && run.dismissedAt === null) {
      const id = `brf:${run.id}`;
      ctx.pushEntry({
        id,
        kind: "briefing_failed",
        bucket: "exceptions",
        priority: 2,
        sortAt: run.finishedAt || run.startedAt,
        title: run.jobName,
        subtitle: run.errorMessage || "",
        unread: resolveUnreadOverride(id, run.id, ctx.bindingUnreadMap, true),
        snoozedUntil: resolveNonDocSnooze(id, run.id, ctx.bindingSnoozeMap, ctx.nowMs),
        briefingRun: run,
      });
    } else if (run.status === "succeeded" && run.documentId && run.batchId) {
      const createdAt = run.finishedAt || run.startedAt;
      const existing = succeededBriefingBatchByDoc.get(run.documentId);
      if (!existing || createdAt > existing.createdAt) {
        succeededBriefingBatchByDoc.set(run.documentId, {
          batchId: run.batchId,
          summary: run.summary ?? run.jobName,
          createdAt,
        });
      }
    }
  }
  return succeededBriefingBatchByDoc;
}

export function collectInboxDocumentEntries(
  docs: readonly DocumentSummary[],
  inboxSpaceId: SpaceId,
  succeededBriefingBatchByDoc: ReadonlyMap<string, InboxBatchDigestMetadata>,
  ctx: CollectorContext,
): void {
  const digestDocIds = new Set<string>();
  for (const doc of docs) {
    if (isSystemInternalDocument(doc) || doc.trashedAt !== null || !doc.unreadAgentUpdate) continue;
    digestDocIds.add(doc.id);
    const rawSnooze = getDocumentInboxSnoozedUntil(doc);
    const auditMeta = ctx.docLatestBatchMap?.[doc.id];
    const briefingMeta = succeededBriefingBatchByDoc.get(doc.id);
    const batchMeta =
      auditMeta && briefingMeta
        ? briefingMeta.createdAt >= auditMeta.createdAt
          ? briefingMeta
          : auditMeta
        : (auditMeta ?? briefingMeta);
    ctx.pushEntry({
      id: `rev:${doc.id}`,
      kind: "digest",
      bucket: "digest",
      priority: 3,
      sortAt: doc.updatedAt,
      title: doc.title,
      subtitle: batchMeta?.summary || doc.excerpt,
      unread: true,
      snoozedUntil: isInboxSnoozeActive(rawSnooze, ctx.nowMs) ? rawSnooze : null,
      doc,
      batchId: batchMeta?.batchId ?? null,
      batchSummary: batchMeta?.summary ?? null,
    });
  }

  const activeProjected = projectInboxDocuments(docs, { inboxSpaceId, nowMs: ctx.nowMs });
  const emittedClipIds = new Set<string>();
  for (const item of activeProjected) {
    if (digestDocIds.has(item.doc.id)) continue;
    if (item.doc.spaceId !== inboxSpaceId && item.doc.kind !== "clip") continue;
    emittedClipIds.add(item.doc.id);
    ctx.pushEntry({
      id: `clip:${item.doc.id}`,
      kind: "clip",
      bucket: "clips",
      priority: 4,
      sortAt: item.doc.updatedAt,
      title: item.doc.title,
      subtitle: item.doc.excerpt,
      unread: item.isUnread,
      snoozedUntil: null,
      doc: item.doc,
    });
  }

  for (const doc of docs) {
    if (digestDocIds.has(doc.id) || emittedClipIds.has(doc.id)) continue;
    const rawSnooze = getDocumentInboxSnoozedUntil(doc);
    if (!isInboxSnoozeActive(rawSnooze, ctx.nowMs) || !rawSnooze) continue;
    const snoozeEndMs = Date.parse(rawSnooze);
    if (!isInboxEligibleDocument(doc, inboxSpaceId, snoozeEndMs + 1)) continue;
    if (doc.spaceId !== inboxSpaceId && doc.kind !== "clip") continue;
    ctx.pushEntry({
      id: `clip:${doc.id}`,
      kind: "clip",
      bucket: "clips",
      priority: 4,
      sortAt: doc.updatedAt,
      title: doc.title,
      subtitle: doc.excerpt,
      unread: isDocumentInboxUnread(doc),
      snoozedUntil: rawSnooze,
      doc,
    });
  }
}
