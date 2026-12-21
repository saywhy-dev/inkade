import { describe, expect, test } from "bun:test";
import { asDocumentId, asSpaceId, asWorkspaceId, type DocumentRecord } from "@inkade/core";
import type React from "react";
import {
  runSingleFlightSaveLoop,
  type AutosaveFlightController,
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

describe("document autosave empty server baseline fail-closed", () => {
  test("runSingleFlightSaveLoop pauses with conflict instead of advancing latestAckVersion when baseline is null", async () => {
    const docId = asDocumentId("doc_autosave_baseline_1");
    const serverV2 = makeDoc({ id: docId, version: 2, contentMarkdown: "remote edit v2" });
    const flight: AutosaveFlightController = {
      docId,
      state: { inFlight: true, pendingMarkdown: null, latestAckVersion: 1 },
      pendingSilent: true,
      activePromise: null,
      disposed: false,
    };

    const docRef = { current: serverV2 } as React.MutableRefObject<DocumentRecord | null>;
    const isDirtyRef = { current: true } as React.MutableRefObject<boolean>;
    const conflictRef = { current: null } as React.MutableRefObject<DocumentConflictState | null>;
    const lastCleanServerBodyRef = { current: null } as React.MutableRefObject<string | null>;
    const lastCleanServerMarkdownRef = { current: null } as React.MutableRefObject<string | null>;

    const statuses: string[] = [];
    const conflicts: Array<DocumentConflictState | null> = [];
    const saveMutateAsyncRef = {
      current: () => Promise.reject(new Error("transient network failure")),
    } as unknown as Parameters<typeof runSingleFlightSaveLoop>[0]["saveMutateAsyncRef"];

    await runSingleFlightSaveLoop({
      flight,
      payload: { targetDocId: docId, markdown: "local draft", expectedVersion: 1, silent: true },
      saveMutateAsyncRef,
      docRef,
      isDirtyRef,
      conflictRef,
      lastCleanServerBodyRef,
      lastCleanServerMarkdownRef,
      setAutosaveStatus: (next) => {
        if (typeof next === "string") statuses.push(next);
      },
      setConflict: (next) => {
        if (typeof next !== "function") conflicts.push(next);
      },
    });

    expect(flight.state.latestAckVersion).toBe(1);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]?.serverDoc?.version).toBe(2);
    expect(statuses.at(-1)).toBe("unsaved");
  });
});
