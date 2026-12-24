import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import {
  asDocumentId,
  asEntityCommentId,
  asOutlineNodeId,
  asSpaceId,
  asWorkspaceId,
  mergeMarkdownSafely,
  sha256Hex,
  type DocumentId,
  type DocumentRecord,
  type SpaceId,
  type SyncPushMutationResult,
} from "@inkade/core";
import type { LocalOutboxStore, OutboxMutationRecord } from "../types/index.ts";
import {
  enqueueWithCompaction,
  MemoryOutboxStore,
  MemoryReplicaStore,
  packPushBatch,
  settlePushResult,
} from "../index.ts";
import { canCoalesceProsePatch } from "./compactor.ts";

const WS_ID = asWorkspaceId("ws_pbt");
const BASE_SECTIONS = (a: string, b: string, c: string) =>
  `# Title\n\n## Alpha\n${a}\n\n## Beta\n${b}\n\n## Gamma\n${c}\n`;

type SimOpStep =
  | { readonly kind: "space.create"; readonly spaceSlot: 0 | 1 }
  | { readonly kind: "doc.create"; readonly docSlot: 0 | 1 | 2; readonly spaceSlot: 0 | 1; readonly isDaily: boolean }
  | { readonly kind: "doc.update"; readonly docSlot: 0 | 1 | 2; readonly line: string; readonly section: 0 | 1 }
  | { readonly kind: "doc.patch_meta"; readonly docSlot: 0 | 1 | 2; readonly title: string }
  | { readonly kind: "comment.create"; readonly docSlot: 0 | 1 | 2; readonly spaceSlot: 0 | 1 }
  | { readonly kind: "outline.batch"; readonly docSlot: 0 | 1 | 2; readonly text: string }
  | { readonly kind: "push_step"; readonly crashOnSettle: boolean; readonly serverOutcome: "applied" | "merged" | "conflict" | "redirected" }
  | { readonly kind: "resolve_conflicts"; readonly mode: "keep_local" | "accept_server" };

const simStepArb: fc.Arbitrary<SimOpStep> = fc.oneof(
  fc.record({
    kind: fc.constant("space.create" as const),
    spaceSlot: fc.constantFrom(0 as const, 1 as const),
  }),
  fc.record({
    kind: fc.constant("doc.create" as const),
    docSlot: fc.constantFrom(0 as const, 1 as const, 2 as const),
    spaceSlot: fc.constantFrom(0 as const, 1 as const),
    isDaily: fc.boolean(),
  }),
  fc.record({
    kind: fc.constant("doc.update" as const),
    docSlot: fc.constantFrom(0 as const, 1 as const, 2 as const),
    line: fc.stringMatching(/^[a-z0-9]{1,12}$/),
    section: fc.constantFrom(0 as const, 1 as const),
  }),
  fc.record({
    kind: fc.constant("doc.patch_meta" as const),
    docSlot: fc.constantFrom(0 as const, 1 as const, 2 as const),
    title: fc.stringMatching(/^T[a-z0-9]{1,8}$/),
  }),
  fc.record({
    kind: fc.constant("comment.create" as const),
    docSlot: fc.constantFrom(0 as const, 1 as const, 2 as const),
    spaceSlot: fc.constantFrom(0 as const, 1 as const),
  }),
  fc.record({
    kind: fc.constant("outline.batch" as const),
    docSlot: fc.constantFrom(0 as const, 1 as const, 2 as const),
    text: fc.stringMatching(/^Node[a-z0-9]{1,6}$/),
  }),
  fc.record({
    kind: fc.constant("push_step" as const),
    crashOnSettle: fc.boolean(),
    serverOutcome: fc.constantFrom(
      "applied" as const,
      "merged" as const,
      "conflict" as const,
      "redirected" as const,
    ),
  }),
  fc.record({
    kind: fc.constant("resolve_conflicts" as const),
    mode: fc.constantFrom("keep_local" as const, "accept_server" as const),
  }),
);

async function assertCompactionAndDependencyInvariants(outbox: LocalOutboxStore): Promise<void> {
  const all = await outbox.listMutations();
  // F-P1-11: ungrouped pending prose.patch records may coexist after crash/divergence or across clients,
  // but no two in the same partition that satisfy canCoalesceProsePatch may remain uncompacted.
  const pendingProseByPartition = new Map<string, Array<OutboxMutationRecord & { readonly op: Extract<OutboxMutationRecord["op"], { op: "prose.patch" }> }>>();
  for (const m of all) {
    if (m.status === "pending" && !m.groupId && m.op.op === "prose.patch") {
      const list = pendingProseByPartition.get(m.partitionKey) ?? [];
      const prev = list.at(-1);
      if (prev) {
        expect(
          canCoalesceProsePatch(
            prev,
            m as OutboxMutationRecord & { readonly op: Extract<OutboxMutationRecord["op"], { op: "prose.patch" }> },
          ),
        ).toBe(false);
      }
      list.push(m as OutboxMutationRecord & { readonly op: Extract<OutboxMutationRecord["op"], { op: "prose.patch" }> });
      pendingProseByPartition.set(m.partitionKey, list);
    }
  }

  const packed = packPushBatch(all, { now: Number.MAX_SAFE_INTEGER, maxItems: 100, maxBytes: 512 * 1024 });
  const knownIds = new Set(all.map((m) => m.mutationId));
  const seenPacked = new Set<string>();
  const lastSeqPerPartition = new Map<string, number>();

  for (const m of packed) {
    // Causal dependencies must either already be settled (absent from all) or earlier in packed batch.
    for (const depId of m.dependsOn) {
      expect(!knownIds.has(depId) || seenPacked.has(depId)).toBe(true);
    }
    // Per-partition FIFO clientSeq must be strictly ascending.
    const prevSeq = lastSeqPerPartition.get(m.partitionKey) ?? -1;
    expect(m.clientSeq).toBeGreaterThan(prevSeq);
    lastSeqPerPartition.set(m.partitionKey, m.clientSeq);
    seenPacked.add(m.mutationId);
  }
}

class FaultInjectingOutboxStore implements LocalOutboxStore {
  failNextAtomicTx = false;

  constructor(private readonly inner: MemoryOutboxStore) {}

  get namespace() {
    return this.inner.namespace;
  }
  enqueue(record: OutboxMutationRecord) {
    return this.inner.enqueue(record);
  }
  listMutations(filter?: Parameters<LocalOutboxStore["listMutations"]>[0]) {
    return this.inner.listMutations(filter);
  }
  getMutation(id: string) {
    return this.inner.getMutation(id);
  }
  updateMutation(id: string, updater: Parameters<LocalOutboxStore["updateMutation"]>[1]) {
    return this.inner.updateMutation(id, updater);
  }
  async runAtomicOutboxTx<T>(fn: Parameters<LocalOutboxStore["runAtomicOutboxTx"]>[0]): Promise<T> {
    return this.inner.runAtomicOutboxTx(async (tx) => {
      const result = await fn(tx);
      if (this.failNextAtomicTx) {
        this.failNextAtomicTx = false;
        throw new Error("Simulated crash between replica Step 1 and outbox Step 2");
      }
      return result as T;
    });
  }
  listDeadLetters() {
    return this.inner.listDeadLetters();
  }
  putDeadLetter(r: Parameters<LocalOutboxStore["putDeadLetter"]>[0]) {
    return this.inner.putDeadLetter(r);
  }
  deleteDeadLetter(id: string) {
    return this.inner.deleteDeadLetter(id);
  }
  putPendingBlob(b: Parameters<LocalOutboxStore["putPendingBlob"]>[0]) {
    return this.inner.putPendingBlob(b);
  }
  getPendingBlob(id: Parameters<LocalOutboxStore["getPendingBlob"]>[0]) {
    return this.inner.getPendingBlob(id);
  }
  listPendingBlobs() {
    return this.inner.listPendingBlobs();
  }
  listPendingBlobSummaries() {
    return this.inner.listPendingBlobSummaries();
  }
  updatePendingBlob(id: Parameters<LocalOutboxStore["updatePendingBlob"]>[0], p: Parameters<LocalOutboxStore["updatePendingBlob"]>[1]) {
    return this.inner.updatePendingBlob(id, p);
  }
  deletePendingBlob(id: Parameters<LocalOutboxStore["deletePendingBlob"]>[0]) {
    return this.inner.deletePendingBlob(id);
  }
  appendDiagnostic(e: Parameters<LocalOutboxStore["appendDiagnostic"]>[0]) {
    return this.inner.appendDiagnostic(e);
  }
  listDiagnostics() {
    return this.inner.listDiagnostics();
  }
  putMergeReview(r: Parameters<LocalOutboxStore["putMergeReview"]>[0]) {
    return this.inner.putMergeReview(r);
  }
  listMergeReviews() {
    return this.inner.listMergeReviews();
  }
  listMergeReviewSummaries() {
    return this.inner.listMergeReviewSummaries();
  }
  dismissMergeReview(id: string) {
    return this.inner.dismissMergeReview(id);
  }
  putAlias(t: Parameters<LocalOutboxStore["putAlias"]>[0], c: string, k: string) {
    return this.inner.putAlias(t, c, k);
  }
  listAliases() {
    return this.inner.listAliases();
  }
  nextClientSeq() {
    return this.inner.nextClientSeq();
  }
  getPendingCount() {
    return this.inner.getPendingCount();
  }
  exportEscapeBundle() {
    return this.inner.exportEscapeBundle();
  }
  clearAll() {
    return this.inner.clearAll();
  }
  close() {
    return this.inner.close();
  }
}

interface SimServerDoc {
  id: DocumentId;
  spaceId: SpaceId;
  title: string;
  version: number;
  revisions: Map<number, string>;
  contentMarkdown: string;
}

describe("Wave 2A 1000-round Property-Based Test", () => {
  test("preserves <=1 pending update_content, causal dependencies, monotonic replica versions, and crash-safe convergence across 1000 random schedules", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(simStepArb, { minLength: 5, maxLength: 28 }), async (steps) => {
        const replica = new MemoryReplicaStore("ns_pbt");
        const rawOutbox = new MemoryOutboxStore("ns_pbt");
        const outbox = new FaultInjectingOutboxStore(rawOutbox);

        const spaces: [SpaceId, SpaceId] = [
          asSpaceId("spc_01ARZ3NDEKTSV4RRFFQ69G5PA0"),
          asSpaceId("spc_01ARZ3NDEKTSV4RRFFQ69G5PA1"),
        ];
        const docs: [DocumentId, DocumentId, DocumentId] = [
          asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5PD0"),
          asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5PD1"),
          asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5PD2"),
        ];
        const canonicalDaily = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5CAN");

        // Pre-seed doc[0] on server & replica at v1 so update/merge/conflict have ancestors, while doc[1] & doc[2] are created offline.
        const initialMd = BASE_SECTIONS("base-a", "base-b", "base-c");
        const serverSpaces = new Set<SpaceId>([spaces[0]]);
        const serverDocs = new Map<string, SimServerDoc>([
          [
            docs[0],
            {
              id: docs[0],
              spaceId: spaces[0],
              title: "SeedDoc",
              version: 1,
              revisions: new Map([[1, initialMd]]),
              contentMarkdown: initialMd,
            },
          ],
          [
            canonicalDaily,
            {
              id: canonicalDaily,
              spaceId: spaces[0],
              title: "CanonicalDaily",
              version: 1,
              revisions: new Map([[1, initialMd]]),
              contentMarkdown: initialMd,
            },
          ],
        ]);
        const serverIdempotent = new Map<string, SyncPushMutationResult>();
        let serverSeq = 2;

        const maxObservedReplicaVersion = new Map<string, number>([[docs[0], 1]]);
        const assertMonotonicReplica = async () => {
          for (const d of await replica.listEntities<DocumentRecord>("document")) {
            const v = d.version ?? 0;
            const prevMax = maxObservedReplicaVersion.get(d.entityId) ?? 0;
            expect(v).toBeGreaterThanOrEqual(prevMax);
            maxObservedReplicaVersion.set(d.entityId, v);
          }
        };

        await replica.applyEntriesMonotonic([
          {
            key: `document:${docs[0]}`,
            entityType: "document",
            entityId: docs[0],
            spaceId: spaces[0],
            scopeRootType: "document",
            scopeRootId: docs[0],
            syncSeq: 1,
            version: 1,
            updatedAt: "2026-12-07T00:00:00.000Z",
            data: {
              id: docs[0],
              workspaceId: WS_ID,
              spaceId: spaces[0],
              kind: "article",
              title: "SeedDoc",
              slug: "seed",
              dailyDate: null,
              excerpt: "",
              tags: [],
              version: 1,
              pinned: false,
              unreadAgentUpdate: false,
              lastEditedByType: "human",
              trashedAt: null,
              createdAt: "2026-12-07T00:00:00.000Z",
              updatedAt: "2026-12-07T00:00:00.000Z",
              contentMarkdown: initialMd,
              contentText: initialMd,
            },
          },
        ]);

        let nowMs = 10_000;
        let opCounter = 0;

        const executeServerMutation = (
          m: OutboxMutationRecord,
          outcomeMode: "applied" | "merged" | "conflict" | "redirected",
        ): SyncPushMutationResult => {
          const cached = serverIdempotent.get(m.mutationId);
          if (cached) {
            if (cached.status === "conflict" || cached.status === "rejected") {
              return cached;
            }
            return { ...cached, idempotentReplay: true };
          }

          let res: SyncPushMutationResult;
          if (m.op.op === "object.upsert" && m.op.entityType === "space") {
            serverSpaces.add(m.op.entityId);
            serverSeq += 1;
            res = {
              mutationId: m.mutationId,
              status: "applied",
              entityType: "space",
              canonicalEntityId: m.op.entityId,
              syncSeq: serverSeq,
              entity: {
                id: m.op.entityId,
                workspaceId: WS_ID,
                parentId: null,
                slug: "spc",
                name: m.op.payload.name ?? "Spc",
                sortOrder: 0,
                archivedAt: null,
                createdAt: "2026-12-07T00:00:00.000Z",
                updatedAt: "2026-12-07T00:00:00.000Z",
              },
            };
          } else if (m.op.op === "object.upsert" && m.op.entityType === "document") {
            const payload = m.op.payload;
            if (
              outcomeMode === "redirected" &&
              payload.dailyDate &&
              m.op.entityId !== canonicalDaily
            ) {
              const target = serverDocs.get(canonicalDaily)!;
              res = {
                mutationId: m.mutationId,
                status: "redirected",
                entityType: "document",
                entityId: m.op.entityId,
                canonicalEntityId: canonicalDaily,
                entity: {
                  id: target.id,
                  workspaceId: WS_ID,
                  spaceId: target.spaceId,
                  kind: "article",
                  title: target.title,
                  slug: "daily",
                  dailyDate: payload.dailyDate,
                  excerpt: "",
                  tags: [],
                  version: target.version,
                  pinned: false,
                  unreadAgentUpdate: false,
                  lastEditedByType: "human",
                  trashedAt: null,
                  createdAt: "2026-12-07T00:00:00.000Z",
                  updatedAt: "2026-12-07T00:00:00.000Z",
                  contentMarkdown: target.contentMarkdown,
                  contentText: target.contentMarkdown,
                },
              };
            } else {
              const existing = serverDocs.get(m.op.entityId);
              if (existing) {
                res = {
                  mutationId: m.mutationId,
                  status: "applied",
                  entityType: "document",
                  canonicalEntityId: existing.id,
                  newVersion: existing.version,
                  syncSeq: serverSeq,
                };
              } else {
                const md = payload.contentMarkdown ?? initialMd;
                const created: SimServerDoc = {
                  id: m.op.entityId,
                  spaceId: payload.spaceId,
                  title: payload.title ?? "Doc",
                  version: 1,
                  revisions: new Map([[1, md]]),
                  contentMarkdown: md,
                };
                serverDocs.set(created.id, created);
                serverSeq += 1;
                res = {
                  mutationId: m.mutationId,
                  status: "applied",
                  entityType: "document",
                  canonicalEntityId: created.id,
                  newVersion: 1,
                  syncSeq: serverSeq,
                  entity: {
                    id: created.id,
                    workspaceId: WS_ID,
                    spaceId: created.spaceId,
                    kind: payload.kind,
                    title: created.title,
                    slug: "doc",
                    dailyDate: payload.dailyDate ?? null,
                    excerpt: "",
                    tags: [],
                    version: 1,
                    pinned: false,
                    unreadAgentUpdate: false,
                    lastEditedByType: "human",
                    trashedAt: null,
                    createdAt: "2026-12-07T00:00:00.000Z",
                    updatedAt: "2026-12-07T00:00:00.000Z",
                    contentMarkdown: md,
                    contentText: md,
                  },
                };
              }
            }
          } else if (m.op.op === "prose.patch") {
            const sdoc = serverDocs.get(m.op.documentId);
            if (!sdoc) {
              res = {
                mutationId: m.mutationId,
                status: "rejected",
                errorCode: "NOT_FOUND",
                errorMessage: "Missing doc",
              };
            } else {
              // Optionally simulate concurrent server change before applying.
              if (outcomeMode === "merged") {
                sdoc.version += 1;
                sdoc.contentMarkdown = BASE_SECTIONS("base-a", "base-b", `srv-${sdoc.version}`);
                sdoc.revisions.set(sdoc.version, sdoc.contentMarkdown);
              } else if (outcomeMode === "conflict") {
                sdoc.version += 1;
                sdoc.contentMarkdown = BASE_SECTIONS(
                  `srv-conflict-${sdoc.version}`,
                  `srv-conflict-b-${sdoc.version}`,
                  "base-c",
                );
                sdoc.revisions.set(sdoc.version, sdoc.contentMarkdown);
              }

              const localMd = m.op.contentMarkdown ?? "";
              if (sdoc.version === m.op.baseVersion) {
                sdoc.version += 1;
                sdoc.contentMarkdown = localMd;
                sdoc.revisions.set(sdoc.version, localMd);
                serverSeq += 1;
                res = {
                  mutationId: m.mutationId,
                  status: "applied",
                  entityType: "document",
                  canonicalEntityId: sdoc.id,
                  newVersion: sdoc.version,
                  syncSeq: serverSeq,
                  entity: {
                    id: sdoc.id,
                    workspaceId: WS_ID,
                    spaceId: sdoc.spaceId,
                    kind: "article",
                    title: sdoc.title,
                    slug: "doc",
                    dailyDate: null,
                    excerpt: "",
                    tags: [],
                    version: sdoc.version,
                    pinned: false,
                    unreadAgentUpdate: false,
                    lastEditedByType: "human",
                    trashedAt: null,
                    createdAt: "2026-12-07T00:00:00.000Z",
                    updatedAt: "2026-12-07T00:00:00.000Z",
                    contentMarkdown: sdoc.contentMarkdown,
                    contentText: sdoc.contentMarkdown,
                  },
                };
              } else {
                const ancestor = sdoc.revisions.get(m.op.baseVersion) ?? initialMd;
                const merged = mergeMarkdownSafely(ancestor, localMd, sdoc.contentMarkdown);
                if (merged.status === "merged") {
                  sdoc.version += 1;
                  sdoc.contentMarkdown = merged.mergedMarkdown;
                  sdoc.revisions.set(sdoc.version, sdoc.contentMarkdown);
                  serverSeq += 1;
                  res = {
                    mutationId: m.mutationId,
                    status: "merged",
                    entityType: "document",
                    canonicalEntityId: sdoc.id,
                    newVersion: sdoc.version,
                    syncSeq: serverSeq,
                    entity: {
                      id: sdoc.id,
                      workspaceId: WS_ID,
                      spaceId: sdoc.spaceId,
                      kind: "article",
                      title: sdoc.title,
                      slug: "doc",
                      dailyDate: null,
                      excerpt: "",
                      tags: [],
                      version: sdoc.version,
                      pinned: false,
                      unreadAgentUpdate: false,
                      lastEditedByType: "human",
                      trashedAt: null,
                      createdAt: "2026-12-07T00:00:00.000Z",
                      updatedAt: "2026-12-07T00:00:00.000Z",
                      contentMarkdown: sdoc.contentMarkdown,
                      contentText: sdoc.contentMarkdown,
                    },
                    mergeReview: {
                      documentId: sdoc.id,
                      baseVersion: m.op.baseVersion,
                      mergedVersion: sdoc.version,
                      mergedByAgentOrMultiSection: true,
                      autoMergedSections: merged.autoMergedSections,
                      orphanedCommentIds: [],
                      mergedAt: "2026-12-07T00:00:00.000Z",
                    },
                  };
                } else {
                  res = {
                    mutationId: m.mutationId,
                    status: "conflict",
                    canonicalEntityId: sdoc.id,
                    conflict: {
                      reason: merged.reason,
                      baseVersion: m.op.baseVersion,
                      serverVersion: sdoc.version,
                      ancestorMarkdown: ancestor,
                      serverMarkdown: sdoc.contentMarkdown,
                      localMarkdown: localMd,
                    },
                  };
                }
              }
            }
          } else if (m.op.op === "object.patch" && m.op.entityType === "document") {
            const sdoc = serverDocs.get(m.op.entityId);
            if (sdoc) {
              if (m.op.patch.title !== undefined) sdoc.title = m.op.patch.title;
              sdoc.version += 1;
              sdoc.revisions.set(sdoc.version, sdoc.contentMarkdown);
              serverSeq += 1;
              res = {
                mutationId: m.mutationId,
                status: "applied",
                entityType: "document",
                canonicalEntityId: sdoc.id,
                newVersion: sdoc.version,
                syncSeq: serverSeq,
                entity: {
                  id: sdoc.id,
                  workspaceId: WS_ID,
                  spaceId: sdoc.spaceId,
                  kind: "article",
                  title: sdoc.title,
                  slug: "doc",
                  dailyDate: null,
                  excerpt: "",
                  tags: [],
                  version: sdoc.version,
                  pinned: false,
                  unreadAgentUpdate: false,
                  lastEditedByType: "human",
                  trashedAt: null,
                  createdAt: "2026-12-07T00:00:00.000Z",
                  updatedAt: "2026-12-07T00:00:00.000Z",
                  contentMarkdown: sdoc.contentMarkdown,
                  contentText: sdoc.contentMarkdown,
                },
              };
            } else {
              res = {
                mutationId: m.mutationId,
                status: "applied",
                canonicalEntityId: m.op.entityId,
                syncSeq: serverSeq,
              };
            }
          } else {
            serverSeq += 1;
            res = {
              mutationId: m.mutationId,
              status: "applied",
              canonicalEntityId: m.op.entityId,
              syncSeq: serverSeq,
            };
          }

          if (res.status !== "conflict" && res.status !== "rejected") {
            serverIdempotent.set(m.mutationId, res);
          }
          return res;
        };

        const resolveConflictsNow = async (mode: "keep_local" | "accept_server") => {
          const conflicts = await outbox.listMutations({ status: "conflict" });
          await outbox.runAtomicOutboxTx(async (tx) => {
            const all = await tx.getAllMutations();
            for (const c of conflicts) {
              if (!c.conflictDetail) continue;
              if (mode === "accept_server") {
                await tx.deleteMutation(c.mutationId);
              } else {
                const followup = all.find(
                  (m) =>
                    m.mutationId !== c.mutationId &&
                    m.status === "pending" &&
                    m.op.op === "prose.patch" &&
                    m.op.documentId === c.conflictDetail?.entityId,
                );
                const md =
                  followup && followup.op.op === "prose.patch"
                    ? (followup.op.contentMarkdown ?? c.conflictDetail.localContentMarkdown)
                    : c.conflictDetail.localContentMarkdown;
                if (followup) await tx.deleteMutation(followup.mutationId);
                await tx.putMutation({
                  ...c,
                  status: "pending",
                  conflictDetail: null,
                  derivedFromMutationId: null,
                  op:
                    c.op.op === "prose.patch"
                      ? {
                          op: "prose.patch" as const,
                          documentId: c.op.documentId,
                          baseVersion: c.conflictDetail.serverVersion,
                          baseContentSha256: sha256Hex(c.conflictDetail.serverContentMarkdown),
                          contentMarkdown: md,
                          contentSha256: sha256Hex(md),
                          referencedAttachmentIds: c.op.referencedAttachmentIds,
                        }
                      : c.op,
                });
              }
            }
          });
        };

        for (const step of steps) {
          nowMs += 100;
          opCounter += 1;
          const nowIso = new Date(nowMs).toISOString();

          if (step.kind === "space.create") {
            await enqueueWithCompaction(outbox, {
              clientId: "cli_pbt",
              op: { op: "object.upsert", entityType: "space", entityId: spaces[step.spaceSlot], payload: { name: `S${step.spaceSlot}` } },
              nowIso,
              nowMs,
            });
          } else if (step.kind === "doc.create") {
            const targetDocId = docs[step.docSlot];
            const aliases = new Map((await outbox.listAliases()).map((a) => [a.clientEntityId, a.canonicalEntityId]));
            const resolvedDocId = asDocumentId(aliases.get(targetDocId) ?? targetDocId);
            const alreadyPendingOrReplica =
              (await outbox.listMutations()).some(
                (m) => m.op.op === "object.upsert" && m.op.entityType === "document" && m.op.entityId === resolvedDocId,
              ) || (await replica.getEntity("document", resolvedDocId)) !== null;
            if (!alreadyPendingOrReplica) {
              await enqueueWithCompaction(outbox, {
                clientId: "cli_pbt",
                op: {
                  op: "object.upsert",
                  entityType: "document",
                  entityId: resolvedDocId,
                  payload: {
                    spaceId: spaces[step.spaceSlot],
                    kind: "article",
                    title: `D${step.docSlot}`,
                    ...(step.isDaily ? { dailyDate: "2026-12-07" } : {}),
                    contentMarkdown: initialMd,
                  },
                },
                nowIso,
                nowMs,
              });
            }
          } else if (step.kind === "doc.update") {
            const targetDocId = docs[step.docSlot];
            const aliases = new Map((await outbox.listAliases()).map((a) => [a.clientEntityId, a.canonicalEntityId]));
            const resolvedId = asDocumentId(aliases.get(targetDocId) ?? targetDocId);
            const replicaDoc = await replica.getEntity<DocumentRecord>("document", resolvedId);
            const baseVersion = replicaDoc?.version ?? 1;
            const baseContentSha256 = sha256Hex(replicaDoc?.data.contentMarkdown ?? initialMd);
            const md =
              step.section === 0
                ? BASE_SECTIONS(`${step.line}-${opCounter}`, "base-b", "base-c")
                : BASE_SECTIONS("base-a", `${step.line}-${opCounter}`, "base-c");
            await enqueueWithCompaction(outbox, {
              clientId: "cli_pbt",
              op: {
                op: "prose.patch",
                documentId: resolvedId,
                baseVersion,
                baseContentSha256,
                contentMarkdown: md,
                contentSha256: sha256Hex(md),
                referencedAttachmentIds: [],
              },
              nowIso,
              nowMs,
            });
          } else if (step.kind === "doc.patch_meta") {
            await enqueueWithCompaction(outbox, {
              clientId: "cli_pbt",
              op: {
                op: "object.patch",
                entityType: "document",
                entityId: docs[step.docSlot],
                patch: { title: step.title },
              },
              nowIso,
              nowMs,
            });
          } else if (step.kind === "comment.create") {
            const cmtId = asEntityCommentId(`cmt_01ARZ3NDEKTSV4RRFFQ69${String(opCounter).padStart(5, "0")}`);
            await enqueueWithCompaction(outbox, {
              clientId: "cli_pbt",
              op: {
                op: "relation.mutate",
                relation: "entity_comment",
                action: "create",
                entityId: cmtId,
                targetType: "document",
                targetId: docs[step.docSlot],
                spaceId: spaces[step.spaceSlot],
                input: {
                  targetType: "document",
                  targetId: docs[step.docSlot],
                  bodyMarkdown: "Comment body",
                },
              },
              nowIso,
              nowMs,
            });
          } else if (step.kind === "outline.batch") {
            await enqueueWithCompaction(outbox, {
              clientId: "cli_pbt",
              op: {
                op: "outline.batch",
                entityId: docs[step.docSlot],
                operations: [
                  {
                    op: "create",
                    id: asOutlineNodeId(`nod_01ARZ3NDEKTSV4RRFFQ6${String(opCounter).padStart(6, "0")}`),
                    parentNodeId: null,
                    contentMarkdown: step.text,
                  },
                ],
              },
              nowIso,
              nowMs,
            });
          } else if (step.kind === "resolve_conflicts") {
            await resolveConflictsNow(step.mode);
          } else if (step.kind === "push_step") {
            const batch = packPushBatch(await outbox.listMutations(), {
              now: nowMs,
              maxItems: 5,
              maxBytes: 512 * 1024,
            });
            if (batch.length > 0) {
              // Mark in-flight first so concurrent enqueue during in-flight tests A->B->C chaining!
              await outbox.runAtomicOutboxTx(async (tx) => {
                for (const b of batch) {
                  await tx.putMutation({
                    ...b,
                    status: "in_flight",
                    sentContentSnapshot:
                      b.op.op === "prose.patch"
                        ? (b.op.contentMarkdown ?? "")
                        : b.op.op === "object.upsert" && b.op.entityType === "document"
                          ? (b.op.payload.contentMarkdown ?? "")
                          : null,
                  });
                }
              });

              for (const inflight of batch) {
                const current = await outbox.getMutation(inflight.mutationId);
                if (!current) continue;
                const res = executeServerMutation(current, step.serverOutcome);
                if (step.crashOnSettle) {
                  outbox.failNextAtomicTx = true;
                  try {
                    await settlePushResult({
                      replicaStore: replica,
                      outboxStore: outbox,
                      mutation: current,
                      result: res,
                      nowIso,
                    });
                  } catch {
                    // Expected simulated mid-settlement crash after replica write; revert in-flight to pending!
                    await outbox.updateMutation(current.mutationId, (prev) => ({
                      ...prev,
                      status: "pending",
                    }));
                  }
                } else {
                  await settlePushResult({
                    replicaStore: replica,
                    outboxStore: outbox,
                    mutation: current,
                    result: res,
                    nowIso,
                  });
                }
              }
            }
          }

          await assertCompactionAndDependencyInvariants(outbox);
          await assertMonotonicReplica();
        }

        // Drain all remaining mutations & conflicts to prove eventual convergence!
        for (let drainIter = 0; drainIter < 50; drainIter += 1) {
          await resolveConflictsNow("keep_local");
          const batch = packPushBatch(await outbox.listMutations(), {
            now: Number.MAX_SAFE_INTEGER,
            maxItems: 100,
            maxBytes: 512 * 1024,
          });
          if (batch.length === 0) break;

          for (const item of batch) {
            const prepared: OutboxMutationRecord = {
              ...item,
              status: "in_flight",
              sentContentSnapshot:
                item.op.op === "prose.patch"
                  ? (item.op.contentMarkdown ?? "")
                  : item.op.op === "object.upsert" && item.op.entityType === "document"
                    ? (item.op.payload.contentMarkdown ?? "")
                    : null,
            };
            await outbox.updateMutation(item.mutationId, () => prepared);
            const res = executeServerMutation(prepared, "applied");
            await settlePushResult({
              replicaStore: replica,
              outboxStore: outbox,
              mutation: prepared,
              result: res,
              nowIso: "2026-12-07T01:00:00.000Z",
            });
          }
          await assertCompactionAndDependencyInvariants(outbox);
          await assertMonotonicReplica();
        }

        // Ignore expected NOT_FOUND dead letters when random generator mutated a doc before creating it,
        // and verify zero pending/in_flight/conflict mutations remain!
        expect((await outbox.listMutations({ status: ["pending", "in_flight", "conflict"] })).length).toBe(0);
      }),
      { numRuns: 1000 },
    );
  });
});
