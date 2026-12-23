import { describe, expect, test } from "bun:test";
import { asDocumentId, asSpaceId, asWorkspaceId, type DocumentRecord } from "@inkade/core";
import {
  createAutosaveFlightController,
  getAutosaveFlightState,
  type CreateAutosaveFlightDeps,
  type SavePayload,
} from "./document-autosave-flight.ts";
import type { DocumentConflictState } from "./useDocumentDetailMutations.ts";

function makeDoc(overrides: Partial<Omit<DocumentRecord, "kind">> = {}): DocumentRecord {
  const base: DocumentRecord = {
    id: asDocumentId("doc_autosave_baseline_1"),
    workspaceId: asWorkspaceId("ws_1"),
    spaceId: asSpaceId("spc_1"),
    visibility: "user",
    trustTier: "owner_authored",
    ownerAttestedAt: null,
    ownerAttestedBy: null,
    ownerAttestedHash: null,
    triage: null,
    kind: "article",
    title: "Baseline test",
    icon: null,
    docStatus: null,
    slug: "baseline-test",
    dailyDate: null,
    contentMarkdown: "server markdown v2",
    contentText: "server markdown v2",
    excerpt: "server markdown v2",
    tags: [],
    sourceUrl: null,
    sourceMeta: null,
    properties: null,
    version: 2,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    trashGeneration: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  };
  return { ...base, ...overrides };
}

describe("document autosave flight controller", () => {
  test("pauses with conflict instead of advancing latestAckVersion when baseline is null", async () => {
    const docId = asDocumentId("doc_autosave_baseline_1");
    const serverV2 = makeDoc({ id: docId, version: 2, contentMarkdown: "remote edit v2" });
    const statuses: string[] = [];
    const conflicts: Array<DocumentConflictState | null> = [];
    const saveMutateAsyncRef = {
      current: () => Promise.reject(new Error("transient network failure")),
    } as unknown as CreateAutosaveFlightDeps["saveMutateAsyncRef"];

    const controller = createAutosaveFlightController({
      initialDocId: docId,
      initialAckVersion: 1,
      saveMutateAsyncRef,
      docRef: { current: serverV2 },
      isDirtyRef: { current: true },
      conflictRef: { current: null },
      lastCleanServerBodyRef: { current: null },
      lastCleanServerMarkdownRef: { current: null },
      setAutosaveStatus: (next) => {
        if (typeof next === "string") statuses.push(next);
      },
      setConflict: (next) => {
        if (typeof next !== "function") conflicts.push(next);
      },
    });

    const result = await controller.queue.enqueue({
      targetDocId: docId,
      markdown: "local draft",
      expectedVersion: 1,
      silent: true,
    });

    expect(result.ok).toBe(false);
    expect(controller.latestAckVersion).toBe(1);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]?.serverDoc?.version).toBe(2);
    expect(statuses.at(-1)).toBe("unsaved");
  });

  test("coalesces concurrent saves, preserves non-silent flag, and drops stale conflict tokens", async () => {
    const docId = asDocumentId("doc_autosave_merge_1");
    const received: SavePayload[] = [];
    let releaseFirst!: (doc: DocumentRecord) => void;
    const firstGate = new Promise<DocumentRecord>((resolve) => {
      releaseFirst = resolve;
    });

    const saveMutateAsyncRef = {
      current: (payload: SavePayload) => {
        received.push(payload);
        if (received.length === 1) return firstGate;
        return Promise.resolve(makeDoc({ id: docId, version: 3, contentMarkdown: payload.markdown }));
      },
    } as unknown as CreateAutosaveFlightDeps["saveMutateAsyncRef"];

    const controller = createAutosaveFlightController({
      initialDocId: docId,
      initialAckVersion: 1,
      saveMutateAsyncRef,
      docRef: { current: makeDoc({ id: docId, version: 1 }) },
      isDirtyRef: { current: true },
      conflictRef: { current: null },
      lastCleanServerBodyRef: { current: "initial" },
      lastCleanServerMarkdownRef: { current: "initial" },
      setAutosaveStatus: () => undefined,
      setConflict: () => undefined,
    });

    const p1 = controller.queue.enqueue({ targetDocId: docId, markdown: "edit-1", expectedVersion: 1, silent: true });
    void controller.queue.enqueue({
      targetDocId: docId,
      markdown: "edit-2",
      expectedVersion: 1,
      resolveConflictToken: "tok-old",
      silent: false,
    });
    void controller.queue.enqueue({ targetDocId: docId, markdown: "edit-3", expectedVersion: 1, silent: true });

    expect(getAutosaveFlightState(controller)).toEqual({
      inFlight: true,
      hasPending: true,
      latestAckVersion: 1,
    });

    releaseFirst(makeDoc({ id: docId, version: 2, contentMarkdown: "edit-1" }));
    const res = await p1;
    expect(res.ok).toBe(true);
    expect(received).toHaveLength(2);
    expect(received[1]).toMatchObject({
      markdown: "edit-3",
      expectedVersion: 2,
      baseCleanMarkdown: "edit-1",
      silent: false,
    });
    expect(received[1]?.resolveConflictToken).toBeUndefined();
    expect(controller.latestAckVersion).toBe(3);
  });

  test("Review #9 P1-F6: strictExpectedVersion preserves emergency draft baseVersion instead of overwriting with latestAckVersion", async () => {
    const docId = asDocumentId("doc_autosave_strict_ver_1");
    const received: SavePayload[] = [];
    const saveMutateAsyncRef = {
      current: (payload: SavePayload) => {
        received.push(payload);
        return Promise.reject(new Error("409 VERSION_CONFLICT"));
      },
    } as unknown as CreateAutosaveFlightDeps["saveMutateAsyncRef"];

    const controller = createAutosaveFlightController({
      initialDocId: docId,
      initialAckVersion: 2,
      saveMutateAsyncRef,
      docRef: { current: makeDoc({ id: docId, version: 2, contentMarkdown: "remote v2 body" }) },
      isDirtyRef: { current: true },
      conflictRef: { current: null },
      lastCleanServerBodyRef: { current: "remote v2 body" },
      lastCleanServerMarkdownRef: { current: "remote v2 body" },
      setAutosaveStatus: () => undefined,
      setConflict: () => undefined,
    });

    const res = await controller.queue.enqueue({
      targetDocId: docId,
      markdown: "offline emergency edit based on v1",
      expectedVersion: 1,
      baseCleanMarkdown: "original v1 body",
      strictExpectedVersion: true,
      silent: true,
    });

    expect(res.ok).toBe(false);
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
      expectedVersion: 1,
      baseCleanMarkdown: "original v1 body",
      strictExpectedVersion: true,
    });
  });
});
