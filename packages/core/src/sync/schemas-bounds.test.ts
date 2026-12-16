import { describe, expect, test } from "bun:test";
import {
  SYNC_CVR_MAX_SERIALIZED_BYTES,
  SYNC_CVR_MAX_TOTAL_ENTITY_IDS,
} from "../types/sync.ts";
import { syncPullCvrRootsSchema } from "./schemas.ts";

interface CvrRootsPayload {
  readonly roots: readonly {
    readonly entityType: string;
    readonly entityIds: readonly string[];
  }[];
}

function buildExactBytesRoots(targetBytes: number): CvrRootsPayload {
  const payload: { roots: Array<{ entityType: string; entityIds: string[] }> } = {
    roots: [{ entityType: "document", entityIds: [] }],
  };
  const ids = payload.roots[0]!.entityIds;
  let currentBytes = JSON.stringify(payload).length;
  while (currentBytes < targetBytes) {
    const separatorBytes = ids.length === 0 ? 0 : 1;
    const available = targetBytes - currentBytes - separatorBytes - 2;
    if (available < 1) break;
    const idLength = Math.min(160, available);
    ids.push("x".repeat(idLength));
    currentBytes += separatorBytes + 2 + idLength;
  }
  return payload;
}

function buildExactCountRoots(count: number): CvrRootsPayload {
  const firstCount = Math.floor(count / 2);
  const secondCount = count - firstCount;
  return {
    roots: [
      {
        entityType: "document",
        entityIds: Array.from({ length: firstCount }, (_, index) => `doc_a_${index}`),
      },
      {
        entityType: "task",
        entityIds: Array.from({ length: secondCount }, (_, index) => `tsk_b_${index}`),
      },
    ],
  };
}

describe("syncPullCvrRootsSchema exact resource boundaries", () => {
  test("accepts exactly the total entity ID cap and rejects one ID above it", () => {
    const exact = buildExactCountRoots(SYNC_CVR_MAX_TOTAL_ENTITY_IDS);
    expect(syncPullCvrRootsSchema.safeParse(exact).success).toBe(true);

    const over = buildExactCountRoots(SYNC_CVR_MAX_TOTAL_ENTITY_IDS + 1);
    const result = syncPullCvrRootsSchema.safeParse(over);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((issue) => issue.message.includes("total entity ID cap"))).toBe(true);
    }
  });

  test("accepts exactly the serialized byte budget and rejects one byte above it", () => {
    const exact = buildExactBytesRoots(SYNC_CVR_MAX_SERIALIZED_BYTES);
    expect(JSON.stringify(exact).length).toBe(SYNC_CVR_MAX_SERIALIZED_BYTES);
    expect(syncPullCvrRootsSchema.safeParse(exact).success).toBe(true);

    const over = buildExactBytesRoots(SYNC_CVR_MAX_SERIALIZED_BYTES + 1);
    expect(JSON.stringify(over).length).toBe(SYNC_CVR_MAX_SERIALIZED_BYTES + 1);
    const result = syncPullCvrRootsSchema.safeParse(over);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((issue) => issue.message.includes("byte limit"))).toBe(true);
    }
  });
});
