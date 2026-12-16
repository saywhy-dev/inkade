import "../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId, asOutlineNodeId, asUserId, asWorkspaceId } from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import { QueryClient } from "@tanstack/react-query";
import { createTestInkadeClient } from "../test-utils/factories.ts";
import { installWebDomHarness, type WebDomHarness } from "../test-utils/dom-harness.ts";
import {
  CONTINUE_LAST_OUTLINE_STORAGE_PREFIX,
  clearContinueLastOutline,
  dismissContinueLastOutlineForDate,
  readContinueLastOutline,
  resolveContinueLastOutlineIdentity,
  writeContinueLastOutline,
} from "./continue-last-storage.ts";
import {
  recordContinueLastOutlineFromBatch,
  resolveEditedOutlineNodeId,
} from "./continue-last-record.ts";
import { removeStorageKey, writeStorageJson } from "./storage.ts";
import { clearUserScopedLocalStorage, inspectLocalDraftRisk } from "./user-scoped-storage.ts";

const DOC_ID = asDocumentId("doc_continue_1");
const NODE_ID = asOutlineNodeId("nod_continue_1");
const OTHER_NODE_ID = asOutlineNodeId("nod_continue_2");

describe("continue-last-storage", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("isolates minimal pointer payloads per origin/user/workspace and never blocks sign-out", () => {
    harness = installWebDomHarness({ url: "http://localhost:3456/" });
    const identityA = resolveContinueLastOutlineIdentity({
      origin: "http://localhost:3456",
      userId: "usr_a",
      workspaceId: "ws_a",
    });
    const identityB = resolveContinueLastOutlineIdentity({
      origin: "http://localhost:3456",
      userId: "usr_b",
      workspaceId: "ws_a",
    });
    const identityOtherWorkspace = resolveContinueLastOutlineIdentity({
      origin: "http://localhost:3456",
      userId: "usr_a",
      workspaceId: "ws_b",
    });
    expect(identityA).not.toBeNull();
    expect(identityB).not.toBeNull();
    expect(identityOtherWorkspace).not.toBeNull();
    if (!identityA || !identityB || !identityOtherWorkspace) return;

    expect(
      writeContinueLastOutline(identityA, {
        docId: DOC_ID,
        nodeId: NODE_ID,
        updatedAt: "2026-12-04T08:00:00.000Z",
      }),
    ).toBe(true);
    const stored = readContinueLastOutline(identityA);
    expect(stored).toEqual({
      docId: DOC_ID,
      nodeId: NODE_ID,
      updatedAt: "2026-12-04T08:00:00.000Z",
    });
    // The payload carries ids only — no document title or body copy.
    const storage = harness.window.localStorage;
    let rawKey: string | null = null;
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key?.startsWith(CONTINUE_LAST_OUTLINE_STORAGE_PREFIX)) {
        rawKey = key;
        break;
      }
    }
    expect(rawKey).not.toBeNull();
    const rawValue = rawKey ? storage.getItem(rawKey) : null;
    expect(rawValue).toContain(DOC_ID);
    expect(rawValue).toContain(NODE_ID);
    expect(rawValue).not.toContain("title");

    expect(readContinueLastOutline(identityB)).toBeNull();
    expect(readContinueLastOutline(identityOtherWorkspace)).toBeNull();
    expect(inspectLocalDraftRisk().total).toBe(0);

    expect(dismissContinueLastOutlineForDate(identityA, "2026-12-04")).toBe(true);
    expect(readContinueLastOutline(identityA)?.dismissedDate).toBe("2026-12-04");
    writeContinueLastOutline(identityA, {
      docId: DOC_ID,
      nodeId: OTHER_NODE_ID,
      updatedAt: "2026-12-04T09:00:00.000Z",
    });
    expect(readContinueLastOutline(identityA)).toEqual({
      docId: DOC_ID,
      nodeId: OTHER_NODE_ID,
      updatedAt: "2026-12-04T09:00:00.000Z",
      dismissedDate: "2026-12-04",
    });

    clearContinueLastOutline(identityA);
    expect(readContinueLastOutline(identityA)).toBeNull();
    expect(inspectLocalDraftRisk().total).toBe(0);
  });

  it("clears records through the shared user-scoped cache cleanup and ignores corrupt payloads", () => {
    harness = installWebDomHarness({ url: "http://localhost:3456/" });
    const identity = resolveContinueLastOutlineIdentity({
      origin: "http://localhost:3456",
      userId: "usr_a",
      workspaceId: "ws_a",
    });
    expect(identity).not.toBeNull();
    if (!identity) return;

    writeContinueLastOutline(identity, {
      docId: DOC_ID,
      nodeId: NODE_ID,
      updatedAt: "2026-12-04T08:00:00.000Z",
    });
    expect(inspectLocalDraftRisk().total).toBe(0);
    clearUserScopedLocalStorage();
    expect(readContinueLastOutline(identity)).toBeNull();
    const remainingKeys: string[] = [];
    for (let index = 0; index < harness.window.localStorage.length; index += 1) {
      const key = harness.window.localStorage.key(index);
      if (key?.startsWith(CONTINUE_LAST_OUTLINE_STORAGE_PREFIX)) remainingKeys.push(key);
    }
    expect(remainingKeys).toEqual([]);

    const corruptKey = `${CONTINUE_LAST_OUTLINE_STORAGE_PREFIX}corrupt`;
    writeStorageJson(harness.window.localStorage, corruptKey, { docId: "bad", nodeId: 42 });
    expect(readContinueLastOutline(identity)).toBeNull();
    removeStorageKey(harness.window.localStorage, corruptKey);
  });

  it("records a persisted node from a local outline batch for the active web identity", () => {
    harness = installWebDomHarness({ url: "http://localhost:3456/" });
    const queryClient = new QueryClient();
    queryClient.setQueryData(inkadeQueryKeys.whoami(), {
      workspaceId: asWorkspaceId("ws_a"),
      principalKind: "user",
      tokenId: null,
      tokenName: "",
      userId: asUserId("usr_a"),
      scope: { permission: "write", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
      visibleSpaces: [],
      effectiveSummary: {
        permission: "write",
        allowedSpaceIds: "*",
        includeDescendants: true,
        tagAllowlist: null,
        allowedEntityTypes: null,
        denyHardDelete: false,
      },
    });
    const client = createTestInkadeClient();
    const identity = resolveContinueLastOutlineIdentity({
      origin: "http://localhost:3456",
      userId: "usr_a",
      workspaceId: "ws_a",
    });
    if (!identity) throw new Error("missing continue-last identity");

    recordContinueLastOutlineFromBatch({
      client,
      queryClient,
      documentId: DOC_ID,
      operations: [{ op: "update", nodeId: NODE_ID, contentMarkdown: "Edited node" }],
    });
    expect(readContinueLastOutline(identity)?.nodeId).toBe(NODE_ID);

    recordContinueLastOutlineFromBatch({
      client,
      queryClient,
      documentId: DOC_ID,
      operations: [{ op: "update", nodeId: OTHER_NODE_ID, collapsed: true }],
    });
    expect(readContinueLastOutline(identity)?.nodeId).toBe(NODE_ID);
    expect(inspectLocalDraftRisk().total).toBe(0);
  });

  it("extracts only genuinely edited outline nodes from local batches", () => {
    expect(
      resolveEditedOutlineNodeId([
        { op: "update", nodeId: NODE_ID, collapsed: true },
        { op: "delete", nodeId: OTHER_NODE_ID },
      ]),
    ).toBeNull();
    expect(
      resolveEditedOutlineNodeId([
        { op: "update", nodeId: OTHER_NODE_ID, contentMarkdown: "Edited" },
        { op: "update", nodeId: NODE_ID, collapsed: false },
      ]),
    ).toBe(OTHER_NODE_ID);
    expect(
      resolveEditedOutlineNodeId(
        [{ op: "create", parentNodeId: null, contentMarkdown: "New node", tempId: "temp_pm_1" }],
        { temp_pm_1: NODE_ID },
      ),
    ).toBe(NODE_ID);
    expect(
      resolveEditedOutlineNodeId(
        [{ op: "create", parentNodeId: null, contentMarkdown: "New node", tempId: "temp_pm_1" }],
        {},
      ),
    ).toBeNull();
  });
});
