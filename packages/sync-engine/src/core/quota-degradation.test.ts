import { describe, expect, test } from "bun:test";
import { asDocumentId, asSpaceId } from "@inkade/core";
import { applyWithQuotaDegradation } from "./engine-pull-apply.ts";
import type { EngineRuntimeContext } from "./engine-types.ts";
import { MemoryReplicaStore } from "./memory-replica-store.ts";
import { DEFAULT_MAX_WARM_DOCS } from "../idb/quota.ts";

function quotaError(): Error {
  const err = new Error("The quota has been exceeded.");
  err.name = "QuotaExceededError";
  return err;
}

function makeDocEntity(index: number, pinned: boolean) {
  const documentId = asDocumentId(`doc_quota_${index}`);
  return {
    key: `document:${documentId}`,
    entityType: "document" as const,
    entityId: documentId,
    spaceId: asSpaceId("spc_quota"),
    scopeRootType: "document" as const,
    scopeRootId: documentId,
    syncSeq: index + 1,
    version: 1,
    updatedAt: new Date(Date.UTC(2026, 0, 1) + index * 60_000).toISOString(),
    data: { id: documentId, pinned },
  };
}

describe("quota degradation level 2 evicts cold documents (S02-P2-3)", () => {
  test("applyWithQuotaDegradation runs the documented cold-document eviction before retrying", async () => {
    const replica = new MemoryReplicaStore("ns_quota_l2");
    const totalDocs = DEFAULT_MAX_WARM_DOCS + 20;
    const entities = Array.from({ length: totalDocs }, (_, i) => makeDocEntity(i, i === 0));
    await replica.applyEntriesMonotonic(entities);

    const levels: number[] = [];
    const diagnostics: string[] = [];
    let attempts = 0;
    const ctx = {
      replicaStore: replica,
      searchIndex: undefined,
      state: {
        quotaDegradedLevel: 0,
        phase: "syncing",
        lastError: null,
      },
      onQuotaDegraded: (level: number) => {
        levels.push(level);
      },
      recordDiagnostic: (_level: string, _phase: string, message: string) => {
        diagnostics.push(message);
        return Promise.resolve();
      },
    } as unknown as EngineRuntimeContext;

    await applyWithQuotaDegradation(ctx, () => {
      attempts += 1;
      if (attempts <= 2) {
        throw quotaError();
      }
      return Promise.resolve();
    });

    expect(attempts).toBe(3);
    expect(levels).toEqual([1, 2]);
    expect(ctx.state.quotaDegradedLevel).toBe(2);
    expect(ctx.state.phase).toBe("syncing");
    expect(diagnostics.some((message) => message.includes("level 2: evicted 19 cold"))).toBe(true);

    // `maxWarmDocs` bounds the cold documents; the pinned document sits on top of that budget.
    const remainingDocs = await replica.listEntities("document");
    expect(remainingDocs).toHaveLength(DEFAULT_MAX_WARM_DOCS + 1);
    // The pinned document is never evicted; eviction is oldest-first.
    expect(remainingDocs.some((doc) => doc.entityId === "doc_quota_0")).toBe(true);
    expect(remainingDocs.some((doc) => doc.entityId === "doc_quota_1")).toBe(false);
  });

  test("level 3 still marks the replica read-only when eviction cannot free space", async () => {
    const replica = new MemoryReplicaStore("ns_quota_l3");
    await replica.applyEntriesMonotonic([makeDocEntity(0, true)]);
    const levels: number[] = [];
    const ctx = {
      replicaStore: replica,
      searchIndex: undefined,
      state: { quotaDegradedLevel: 0, phase: "syncing", lastError: null },
      onQuotaDegraded: (level: number) => {
        levels.push(level);
      },
      recordDiagnostic: () => Promise.resolve(),
    } as unknown as EngineRuntimeContext;

    let captured: unknown = null;
    try {
      await applyWithQuotaDegradation(ctx, () => Promise.reject(quotaError()));
    } catch (err) {
      captured = err;
    }
    expect((captured as Error | null)?.message).toContain("quota");
    expect(levels).toEqual([1, 2, 3]);
    expect(ctx.state.phase).toBe("degraded_quota");
  });
});
