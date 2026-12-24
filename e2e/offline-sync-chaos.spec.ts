import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import type { Page } from "@playwright/test";
import {
  asDocumentId,
  asSpaceId,
  createClientDeterministicId,
  createDailyTemplateNodeId,
  ID_PREFIXES,
  SYNC_BLOB_CHUNK_MAX_BYTES,
  SYNC_WIRE_PROTOCOL_VERSION,
  type SyncMutationEnvelope,
  type SyncMutationOp,
  type SyncPullResponse,
  type SyncPushResponse,
} from "../packages/core/src/index.ts";
import {
  apiJson,
  expect,
  MOD_KEY,
  resetClientAppearanceAndLocale,
  test,
  uniqueSuffix,
} from "./fixtures.ts";
import { waitForTwoFrames } from "./helpers/ui.ts";
import {
  inspectPhysicalBrowserStorage,
  inspectSyncSqlite,
  waitForReplicaReady,
  waitForSwControl,
} from "./helpers/sqlite-diagnostics.ts";

interface TokenScopePayload {
  readonly permission: "read" | "write";
  readonly spaceIds: readonly string[];
  readonly includeDescendants?: boolean;
  readonly denyHardDelete?: boolean;
}

function sha256HexLocal(input: string | Uint8Array): string {
  return createHash("sha256").update(input).digest("hex");
}

function makePushEnvelope(
  clientId: string,
  clientSeq: number,
  partitionKey: string,
  op: SyncMutationOp,
  prefix = "chaos",
): SyncMutationEnvelope {
  return {
    mutationId: `mut_${prefix}_${createClientDeterministicId(ID_PREFIXES.event).slice(4)}`,
    clientId,
    clientSeq,
    partitionKey,
    createdAt: new Date().toISOString(),
    op,
  };
}

async function readPopoverRoleText(page: Page): Promise<string> {
  const popover = page.getByTestId("sync-status-popover");
  if ((await popover.count()) === 0 || !(await popover.isVisible())) {
    await page.getByTestId("sync-status-pill").click();
    await expect(popover).toBeVisible();
  }
  return (await popover.innerText()).trim();
}

async function expectOfflinePendingSyncPill(page: Page): Promise<void> {
  const pill = page.getByTestId("sync-status-pill");
  await expect(pill).toHaveAttribute("data-sync-tone", "warning");
  await expect(pill).toHaveAttribute("data-sync-quiet", "false");
  await expect(pill).toContainText(/离线|Offline/i);
  await expect(pill).toContainText(/待同步|pending/i);
  await expect(page.getByTestId("document-autosave-status")).toHaveCount(0);
  const popoverText = await readPopoverRoleText(page);
  expect(popoverText).toMatch(/已断网|离线|Offline/i);
  expect(popoverText).toMatch(/等待同步|waiting to sync/i);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("sync-status-popover")).toBeHidden();
}

test.describe("Wave 5C · Offline Sync Chaos & Protocol Verification", () => {
  test("Scenario 1 · Real CDP setOffline(true) offline edit survives reload and converges on reconnect", async ({
    page,
    context,
    request,
    seeder,
  }) => {
    await resetClientAppearanceAndLocale(page);

    const spaceRes = await apiJson<{ readonly space: { readonly id: string } }>(
      request,
      "POST",
      "/api/v1/spaces",
      {
        data: { name: `Chaos S1 ${uniqueSuffix("sp")}`, icon: "book" },
      },
    );
    expect(spaceRes.status).toBe(201);
    seeder.trackSpace(spaceRes.body.space.id);

    const doc = await seeder.createDocument({
      spaceId: spaceRes.body.space.id,
      kind: "article",
      title: `Offline Survival ${uniqueSuffix("doc")}`,
      contentMarkdown: "# Offline Survival\n\nInitial online paragraph.",
    });

    await page.goto(`/docs/${doc.id}?mode=edit`, { waitUntil: "domcontentloaded" });
    await waitForSwControl(page);
    await waitForReplicaReady(page);

    const editor = page.locator(".ProseMirror[contenteditable='true']").first();
    await expect(editor).toContainText("Initial online paragraph.", { timeout: 20_000 });
    await waitForTwoFrames(page);

    // Trigger genuine Chromium CDP offline mode and wait for the sync engine to observe it
    await context.setOffline(true);
    await expect
      .poll(() => page.evaluate(() => navigator.onLine))
      .toBe(false);
    const pill = page.getByTestId("sync-status-pill");
    await expect
      .poll(async () => (await readPopoverRoleText(page)).includes("已断网"))
      .toBe(true);
    await page.keyboard.press("Escape");

    const offlineMarker = `OFFLINE-SURVIVAL-${uniqueSuffix("edit")}`;
    await editor.locator("p").last().click();
    await expect(editor).toBeFocused();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.insertText(offlineMarker);
    await page.keyboard.press(`${MOD_KEY}+s`);

    // Assert SQLite outbox_mutations captures the mutation without leaking plaintext body
    await expect
      .poll(async () => {
        const sqlite = await inspectSyncSqlite(page);
        expect(JSON.stringify(sqlite)).not.toContain(offlineMarker);
        return sqlite.outboxMutations.some(
          (row) =>
            row.entityId === doc.id &&
            (row.opKind === "prose.patch" || row.opKind === "object.upsert") &&
            row.status === "pending",
        );
      })
      .toBe(true);

    // Assert header SyncStatusPill visibly reports offline / pending outbox state
    await expect(pill).toHaveAttribute("data-sync-quiet", "false");
    const popoverText = await readPopoverRoleText(page);
    expect(popoverText).toContain("已断网");
    expect(popoverText).toContain("等待同步");
    const diagnosticsSummary = page.getByTestId("sync-pill-diagnostics").locator("summary");
    await diagnosticsSummary.click();
    await expect(page.getByTestId("sync-pill-diagnostics")).toContainText("待推送队列");
    await page.keyboard.press("Escape");

    // Full page reload while still offline (served from Workbox injectManifest precache)
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForReplicaReady(page);
    await expect
      .poll(async () => (await readPopoverRoleText(page)).includes("已断网"))
      .toBe(true);
    await page.keyboard.press("Escape");
    await expect
      .poll(async () => {
        const sqlite = await inspectSyncSqlite(page);
        expect(JSON.stringify(sqlite)).not.toContain(offlineMarker);
        return sqlite.outboxMutations.some(
          (row) =>
            row.entityId === doc.id &&
            (row.opKind === "prose.patch" || row.opKind === "object.upsert") &&
            row.status === "pending",
        );
      })
      .toBe(true);

    // Re-enable network and assert automatic outbox convergence onto live server
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    const retryBtn = page.getByRole("button", { name: /重试连接|Retry/i });
    if ((await retryBtn.count()) > 0 && (await retryBtn.isVisible())) {
      await retryBtn.click();
    }

    await expect
      .poll(
        async () => {
          const remote = await apiJson<{
            readonly document: { readonly contentMarkdown: string };
          }>(request, "GET", `/api/v1/documents/${doc.id}`);
          return remote.body.document.contentMarkdown.includes(offlineMarker);
        },
        { timeout: 25_000 },
      )
      .toBe(true);

    await expect
      .poll(async () => {
        const sqlite = await inspectSyncSqlite(page);
        return sqlite.outboxMutationCount;
      })
      .toBe(0);
  });

  test("Scenario 2 · Concurrent offline + agent/server edit triggers 3-way auto-merge & highlight re-anchor, isolates conflict across partitions, and resolves via duplicateOf", async ({
    request,
    seeder,
  }) => {
    const spRes = await apiJson<{ readonly space: { readonly id: string } }>(
      request,
      "POST",
      "/api/v1/spaces",
      {
        data: { name: `Merge Space ${uniqueSuffix("sp")}`, icon: "book" },
      },
    );
    expect(spRes.status).toBe(201);
    const spaceId = spRes.body.space.id;
    seeder.trackSpace(spaceId);

    const baselineMarkdown = [
      "# Concurrent Merge Spec",
      "",
      "## Section One",
      "Alpha anchor quote",
      "",
      "## Section Two",
      "Beta anchor quote",
      "",
    ].join("\n");

    const docA = await seeder.createDocument({
      spaceId,
      kind: "article",
      title: `Merge Target ${uniqueSuffix("docA")}`,
      contentMarkdown: baselineMarkdown,
    });
    const docB = await seeder.createDocument({
      spaceId,
      kind: "article",
      title: `Isolated Partition ${uniqueSuffix("docB")}`,
      contentMarkdown: "# Doc B\n\nClean partition line.",
    });

    // Attach two open comments on docA (Section One will be rewritten -> orphaned; Section Two survives -> anchored)
    const hlAlphaRes = await apiJson<{ readonly comment: { readonly id: string } }>(
      request,
      "POST",
      "/api/v1/comments",
      {
        data: {
          targetType: "document",
          targetId: docA.id,
          anchorKind: "text_quote",
          color: "amber",
          anchor: {
            quote: "Alpha anchor quote",
            prefixContext: "## Section One\n",
            suffixContext: "",
          },
          bodyMarkdown: "Alpha highlight",
        },
      },
    );
    expect(hlAlphaRes.status).toBe(201);

    const hlBetaRes = await apiJson<{ readonly comment: { readonly id: string } }>(
      request,
      "POST",
      "/api/v1/comments",
      {
        data: {
          targetType: "document",
          targetId: docA.id,
          anchorKind: "text_quote",
          color: "emerald",
          anchor: {
            quote: "Beta anchor quote",
            prefixContext: "## Section Two\n",
            suffixContext: "",
          },
          bodyMarkdown: "Beta highlight",
        },
      },
    );
    expect(hlBetaRes.status).toBe(201);

    // Issue write-scoped agent token so server mutation executes as actorType = "agent"
    const tokenRes = await apiJson<{
      readonly token: { readonly id: string };
      readonly rawToken: string;
    }>(request, "POST", "/api/v1/tokens", {
      data: {
        name: `Merge Agent ${uniqueSuffix("tok")}`,
        scope: {
          permission: "write",
          spaceIds: [spaceId],
          includeDescendants: true,
          denyHardDelete: true,
        } satisfies TokenScopePayload,
      },
    });
    expect(tokenRes.status).toBe(201);
    seeder.trackToken(tokenRes.body.token.id);
    const agentToken = tokenRes.body.rawToken;

    const agentServerMarkdown = baselineMarkdown.replace(
      "Alpha anchor quote",
      "Gamma agent rewrite target",
    );
    const agentPatchRes = await apiJson<{
      readonly document: {
        readonly version: number;
        readonly lastEditedByType: string;
      };
    }>(request, "PATCH", `/api/v1/documents/${docA.id}`, {
      token: agentToken,
      data: {
        contentMarkdown: agentServerMarkdown,
        expectedVersion: 1,
      },
    });
    expect(agentPatchRes.status).toBe(200);
    expect(agentPatchRes.body.document.version).toBe(2);
    expect(agentPatchRes.body.document.lastEditedByType).toBe("agent");

    // 2A. Disjoint Section Two offline edit -> 3-way auto-merge
    const clientId = `cli_s2_${uniqueSuffix("dev")}`;
    const offlineMergedMarkdown = baselineMarkdown.replace(
      "Beta anchor quote",
      "Beta anchor quote\nOffline human addendum in section two.",
    );
    const mergePushRes = await apiJson<SyncPushResponse>(
      request,
      "POST",
      "/api/v1/sync/push",
      {
        data: {
          clientId,
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          mutations: [
            makePushEnvelope(
              clientId,
              1,
              `doc:${docA.id}`,
              {
                op: "prose.patch",
                documentId: asDocumentId(docA.id),
                baseVersion: 1,
                baseContentSha256: sha256HexLocal(baselineMarkdown),
                contentMarkdown: offlineMergedMarkdown,
                contentSha256: sha256HexLocal(offlineMergedMarkdown),
                referencedAttachmentIds: [],
              },
              "s2merge",
            ),
          ],
        },
      },
    );
    expect(mergePushRes.status).toBe(200);
    const mergeItem = mergePushRes.body.results[0];
    expect(mergeItem?.status).toBe("merged");
    expect(mergeItem?.newVersion).toBe(3);
    expect(mergeItem?.mergeReview).toBeDefined();
    expect(mergeItem?.mergeReview?.serverLastEditedByType).toBe("agent");
    expect(mergeItem?.mergeReview?.orphanedCommentIds).toContain(
      hlAlphaRes.body.comment.id,
    );

    const afterMergeDoc = await apiJson<{
      readonly document: { readonly contentMarkdown: string; readonly version: number };
    }>(request, "GET", `/api/v1/documents/${docA.id}`);
    expect(afterMergeDoc.status).toBe(200);
    expect(afterMergeDoc.body.document.contentMarkdown).toContain(
      "Gamma agent rewrite target",
    );
    expect(afterMergeDoc.body.document.contentMarkdown).toContain(
      "Offline human addendum in section two.",
    );

    const revisionsRes = await apiJson<{
      readonly revisions: readonly {
        readonly version: number;
        readonly changeSummary: string;
      }[];
    }>(request, "GET", `/api/v1/documents/${docA.id}/revisions`);
    expect(revisionsRes.status).toBe(200);
    expect(
      revisionsRes.body.revisions.some(
        (rev) => rev.changeSummary === "offline_auto_merge",
      ),
    ).toBe(true);

    const highlightsAfter = await apiJson<{
      readonly comments: readonly {
        readonly id: string;
        readonly anchor?: { readonly anchorStatus?: string } | null;
      }[];
    }>(request, "GET", `/api/v1/comments?targetType=document&targetId=${encodeURIComponent(docA.id)}`);
    expect(highlightsAfter.status).toBe(200);
    const hlAlphaAfter = highlightsAfter.body.comments.find(
      (h) => h.id === hlAlphaRes.body.comment.id,
    );
    const hlBetaAfter = highlightsAfter.body.comments.find(
      (h) => h.id === hlBetaRes.body.comment.id,
    );
    expect(hlAlphaAfter?.anchor?.anchorStatus).toBe("orphaned");
    expect(hlBetaAfter?.anchor?.anchorStatus).toBe("anchored");

    // 2B. Same-section overlap on docA + independent mutation on docB in same batch
    const conflictLocalMd = baselineMarkdown.replace(
      "Alpha anchor quote",
      "Offline human conflicting rewrite of section one.",
    );
    const docBUpdatedMd = "# Doc B\n\nIndependent partition succeeded without blocking.";
    const conflictBatchRes = await apiJson<SyncPushResponse>(
      request,
      "POST",
      "/api/v1/sync/push",
      {
        data: {
          clientId,
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          mutations: [
            makePushEnvelope(
              clientId,
              2,
              `doc:${docA.id}`,
              {
                op: "prose.patch",
                documentId: asDocumentId(docA.id),
                baseVersion: 1,
                baseContentSha256: sha256HexLocal(baselineMarkdown),
                contentMarkdown: conflictLocalMd,
                contentSha256: sha256HexLocal(conflictLocalMd),
                referencedAttachmentIds: [],
              },
              "s2conflict",
            ),
            makePushEnvelope(
              clientId,
              3,
              `doc:${docB.id}`,
              {
                op: "prose.patch",
                documentId: asDocumentId(docB.id),
                baseVersion: 1,
                baseContentSha256: sha256HexLocal("# Doc B\n\nClean partition line."),
                contentMarkdown: docBUpdatedMd,
                contentSha256: sha256HexLocal(docBUpdatedMd),
                referencedAttachmentIds: [],
              },
              "s2indep",
            ),
          ],
        },
      },
    );
    expect(conflictBatchRes.status).toBe(200);
    const conflictResult = conflictBatchRes.body.results[0];
    const independentResult = conflictBatchRes.body.results[1];
    expect(conflictResult?.status).toBe("conflict");
    expect(conflictResult?.conflict?.reason).toBe("overlapping_changes");
    expect(conflictResult?.conflict?.localMarkdown).toBe(conflictLocalMd);
    expect(conflictResult?.conflict?.serverMarkdown).toContain(
      "Gamma agent rewrite target",
    );
    expect(independentResult?.status).toBe("applied");

    // Resolve via duplicateOf independent copy + accept server on original docA
    const duplicateDocId = createClientDeterministicId(ID_PREFIXES.document);
    seeder.trackDocument(duplicateDocId);

    const duplicatePushRes = await apiJson<SyncPushResponse>(
      request,
      "POST",
      "/api/v1/sync/push",
      {
        data: {
          clientId,
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          mutations: [
            makePushEnvelope(
              clientId,
              4,
              `doc:${duplicateDocId}`,
              {
                op: "object.upsert",
                entityType: "document",
                entityId: duplicateDocId,
                payload: {
                  spaceId: asSpaceId(spaceId),
                  kind: "article",
                  title: "Merge Target (Offline Copy)",
                  contentMarkdown: conflictLocalMd,
                  sourceMeta: { duplicateOf: docA.id },
                  tags: [],
                  pinned: false,
                },
              },
              "s2dup",
            ),
          ],
        },
      },
    );
    expect(duplicatePushRes.status).toBe(200);
    expect(duplicatePushRes.body.results[0]?.status).toBe("applied");

    const pullVerify = await apiJson<SyncPullResponse>(
      request,
      "POST",
      "/api/v1/sync/pull",
      {
        data: {
          clientId: `cli_s2_reader_${uniqueSuffix("rd")}`,
          minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          mode: "bootstrap_full",
          lastSyncSeq: 0,
        },
      },
    );
    expect(pullVerify.status).toBe(200);

    const originalAfterRes = await apiJson<{
      readonly document: { readonly contentMarkdown: string; readonly version: number };
    }>(request, "GET", `/api/v1/documents/${docA.id}`);
    const duplicateAfterRes = await apiJson<{
      readonly document: {
        readonly id: string;
        readonly contentMarkdown: string;
        readonly sourceMeta?: { readonly duplicateOf?: string } | null;
      };
    }>(request, "GET", `/api/v1/documents/${duplicateDocId}`);

    expect(originalAfterRes.status).toBe(200);
    expect(originalAfterRes.body.document.version).toBe(3);
    expect(originalAfterRes.body.document.contentMarkdown).toContain(
      "Gamma agent rewrite target",
    );
    expect(duplicateAfterRes.status).toBe(200);
    expect(duplicateAfterRes.body.document.contentMarkdown).toBe(conflictLocalMd);
    expect(duplicateAfterRes.body.document.sourceMeta?.duplicateOf).toBe(docA.id);
  });

  test("Scenario 3 · Dual-offline-device Daily natural-key redirect, alias rewrite, and nod_dtpl_* deduplication", async ({
    request,
    seeder,
  }) => {
    const spacesRes = await apiJson<{
      readonly spaces: readonly { readonly id: string; readonly workspaceId: string }[];
    }>(request, "GET", "/api/v1/spaces");
    expect(spacesRes.status).toBe(200);
    const dailySpace = spacesRes.body.spaces.find((sp) => sp.id === "spc_daily");
    expect(dailySpace).toBeDefined();
    const workspaceId = dailySpace!.workspaceId;

    // Pick a fresh synthetic future date per run so repeated invocations on the same worker stay clean
    const daySeed = 10 + (Math.floor(Date.now() % 18));
    const yearSeed = 2032 + (Math.floor(Math.random() * 5));
    const dailyDate = `${yearSeed}-05-${String(daySeed).padStart(2, "0")}`;

    const tplNode0 = createDailyTemplateNodeId(
      workspaceId,
      dailyDate,
      "tpl_daily_std",
      0,
    );
    const dev1DocId = createClientDeterministicId(ID_PREFIXES.document);
    const dev1NoteId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    const dev2DocId = createClientDeterministicId(ID_PREFIXES.document);
    const dev2NoteId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    seeder.trackDocument(dev1DocId);

    const client1 = `cli_daily_dev1_${uniqueSuffix("1")}`;
    const dev1Res = await apiJson<SyncPushResponse>(
      request,
      "POST",
      "/api/v1/sync/push",
      {
        data: {
          clientId: client1,
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          mutations: [
            makePushEnvelope(
              client1,
              1,
              `daily:${dailyDate}`,
              {
                op: "object.upsert",
                entityType: "document",
                entityId: dev1DocId,
                payload: {
                  spaceId: asSpaceId("spc_daily"),
                  kind: "outline",
                  title: `Daily · ${dailyDate}`,
                  dailyDate,
                  contentMarkdown: "",
                  tags: [],
                  pinned: false,
                },
              },
              "d1c",
            ),
            makePushEnvelope(
              client1,
              2,
              `daily:${dailyDate}`,
              {
                op: "outline.batch",
                entityId: dev1DocId,
                dailyDate,
                operations: [
                  {
                    op: "create",
                    id: tplNode0,
                    parentNodeId: null,
                    contentMarkdown: "Morning Priorities",
                  },
                  {
                    op: "create",
                    id: dev1NoteId,
                    parentNodeId: tplNode0,
                    contentMarkdown: "Device 1 offline bullet",
                    checked: false,
                  },
                ],
              },
              "d1b",
            ),
          ],
        },
      },
    );
    expect(dev1Res.status).toBe(200);
    expect(dev1Res.body.results.every((r) => r.status === "applied")).toBe(true);

    // Device 2 pushes its own offline Daily doc + identical deterministic nod_dtpl_* + follow-up edit using dev2DocId
    const client2 = `cli_daily_dev2_${uniqueSuffix("2")}`;
    const dev2Res = await apiJson<SyncPushResponse>(
      request,
      "POST",
      "/api/v1/sync/push",
      {
        data: {
          clientId: client2,
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          mutations: [
            makePushEnvelope(
              client2,
              1,
              `daily:${dailyDate}`,
              {
                op: "object.upsert",
                entityType: "document",
                entityId: dev2DocId,
                payload: {
                  spaceId: asSpaceId("spc_daily"),
                  kind: "outline",
                  title: `Daily · ${dailyDate}`,
                  dailyDate,
                  contentMarkdown: "",
                  tags: [],
                  pinned: false,
                },
              },
              "d2c",
            ),
            makePushEnvelope(
              client2,
              2,
              `daily:${dailyDate}`,
              {
                op: "outline.batch",
                entityId: dev2DocId,
                dailyDate,
                operations: [
                  {
                    op: "create",
                    id: tplNode0,
                    parentNodeId: null,
                    contentMarkdown: "Morning Priorities",
                  },
                  {
                    op: "create",
                    id: dev2NoteId,
                    parentNodeId: tplNode0,
                    contentMarkdown: "Device 2 initial bullet",
                    checked: false,
                  },
                ],
              },
              "d2b1",
            ),
            makePushEnvelope(
              client2,
              3,
              `daily:${dailyDate}`,
              {
                op: "outline.batch",
                entityId: dev2DocId,
                operations: [
                  {
                    op: "update",
                    nodeId: dev2NoteId,
                    contentMarkdown: "Device 2 edited via alias rewrite",
                  },
                ],
              },
              "d2b2",
            ),
          ],
        },
      },
    );
    expect(dev2Res.status).toBe(200);
    expect(dev2Res.body.results[0]?.status).toBe("redirected");
    expect(dev2Res.body.results[0]?.canonicalEntityId).toBe(dev1DocId);
    expect(dev2Res.body.results[1]?.status).toBe("applied");
    expect(dev2Res.body.results[1]?.canonicalEntityId).toBe(dev1DocId);
    expect(dev2Res.body.results[2]?.status).toBe("applied");
    expect(dev2Res.body.results[2]?.canonicalEntityId).toBe(dev1DocId);

    const nodesRes = await apiJson<{
      readonly nodes: readonly {
        readonly id: string;
        readonly parentNodeId: string | null;
        readonly contentMarkdown: string;
        readonly deletedAt: string | null;
      }[];
    }>(request, "GET", `/api/v1/documents/${dev1DocId}/nodes`);
    expect(nodesRes.status).toBe(200);
    const activeNodes = nodesRes.body.nodes.filter((n) => n.deletedAt === null);

    expect(activeNodes.filter((n) => n.id === tplNode0)).toHaveLength(1);
    expect(
      activeNodes.find((n) => n.id === dev1NoteId)?.contentMarkdown,
    ).toBe("Device 1 offline bullet");
    expect(
      activeNodes.find((n) => n.id === dev2NoteId)?.contentMarkdown,
    ).toBe("Device 2 edited via alias rewrite");

    const ghostRes = await apiJson(request, "GET", `/api/v1/documents/${dev2DocId}`);
    expect(ghostRes.status).toBe(404);
  });

  test.describe("Scenario 4 · Chaos Protocol Probes", () => {
    test("4a · >400KB chunked blob upload + oversize pull streaming SHA-256 verification", async ({
      request,
      seeder,
    }) => {
      const spRes = await apiJson<{ readonly space: { readonly id: string } }>(
        request,
        "POST",
        "/api/v1/spaces",
        {
          data: { name: `Chunk Chaos ${uniqueSuffix("sp")}`, icon: "book" },
        },
      );
      expect(spRes.status).toBe(201);
      const spaceId = spRes.body.space.id;
      seeder.trackSpace(spaceId);

      // Live-server >400KB chunk upload + oversize pointer pull + GET entity SHA-256 verification
      const hugeBody = `# Huge Chaos Payload\n\n${"z".repeat(455 * 1024)}`;
      const hugeBytes = new TextEncoder().encode(hugeBody);
      const hugeSha = sha256HexLocal(hugeBytes);
      const chunk0 = hugeBytes.subarray(0, SYNC_BLOB_CHUNK_MAX_BYTES);
      const chunk1 = hugeBytes.subarray(SYNC_BLOB_CHUNK_MAX_BYTES);
      expect(chunk1.byteLength).toBeGreaterThan(0);

      const up0Res = await request.fetch(
        `/api/v1/sync/blobs/${hugeSha}/chunks/0?totalChunks=2`,
        {
          method: "POST",
          headers: { "Content-Type": "application/octet-stream" },
          data: Buffer.from(chunk0),
        },
      );
      expect(up0Res.status()).toBe(200);
      expect(((await up0Res.json()) as { complete: boolean }).complete).toBe(false);

      const up1Res = await request.fetch(
        `/api/v1/sync/blobs/${hugeSha}/chunks/1?totalChunks=2`,
        {
          method: "POST",
          headers: { "Content-Type": "application/octet-stream" },
          data: Buffer.from(chunk1),
        },
      );
      expect(up1Res.status()).toBe(201);
      expect(((await up1Res.json()) as { complete: boolean }).complete).toBe(true);

      const hugeDocId = createClientDeterministicId(ID_PREFIXES.document);
      seeder.trackDocument(hugeDocId);
      const blobClientId = `cli_blob_${uniqueSuffix("b")}`;
      const pushHugeRes = await apiJson<SyncPushResponse>(
        request,
        "POST",
        "/api/v1/sync/push",
        {
          data: {
            clientId: blobClientId,
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            mutations: [
              makePushEnvelope(
                blobClientId,
                1,
                `doc:${hugeDocId}`,
                {
                  op: "object.upsert",
                  entityType: "document",
                  entityId: hugeDocId,
                  payload: {
                    spaceId: asSpaceId(spaceId),
                    kind: "article",
                    title: "Huge Streamed Doc",
                    contentBlobSha256: hugeSha,
                    tags: [],
                    pinned: false,
                  },
                },
                "huge",
              ),
            ],
          },
        },
      );
      expect(pushHugeRes.status).toBe(200);
      expect(pushHugeRes.body.results[0]?.status).toBe("applied");

      // Paginate bootstrap_full until hugeDocId pointer appears with oversize: true
      let oversizeEntitySha: string | null = null;
      let pullCursor: string | null = null;
      do {
        const pullPage: { readonly status: number; readonly body: SyncPullResponse } =
          await apiJson<SyncPullResponse>(
            request,
            "POST",
            "/api/v1/sync/pull",
            {
              data: {
                clientId: `cli_blob_pull_${uniqueSuffix("p")}`,
                minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
                maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
                mode: "bootstrap_full",
                lastSyncSeq: 0,
                ...(pullCursor ? { cursor: pullCursor } : {}),
              },
            },
          );
        expect(pullPage.status).toBe(200);
        const match = pullPage.body.entries.find(
          (entry: SyncPullResponse["entries"][number]) =>
            entry.entityType === "document" &&
            entry.entityId === hugeDocId &&
            entry.op === "put",
        );
        if (match && match.op === "put" && match.oversize === true) {
          oversizeEntitySha = match.contentSha256;
          break;
        }
        pullCursor = pullPage.body.hasMore ? pullPage.body.nextCursor : null;
      } while (pullCursor !== null);
      expect(oversizeEntitySha).not.toBeNull();

      const entityRes = await request.fetch(
        `/api/v1/sync/entities/document/${hugeDocId}`,
        { method: "GET" },
      );
      expect(entityRes.status()).toBe(200);
      expect(entityRes.headers()["x-inkade-content-sha256"]).toBe(oversizeEntitySha);
      const streamedBody = (await entityRes.json()) as {
        readonly contentSha256: string;
        readonly data: { readonly contentMarkdown: string };
      };
      expect(streamedBody.contentSha256).toBe(oversizeEntitySha);
      expect(sha256HexLocal(JSON.stringify(streamedBody.data))).toBe(oversizeEntitySha);
      expect(streamedBody.data.contentMarkdown).toBe(hugeBody);
      expect(sha256HexLocal(streamedBody.data.contentMarkdown)).toBe(hugeSha);
    });

    test("4a-browser · Real-browser HTTP 413 push batch-halving resilience across 2 document partitions", async ({
      page,
      context,
      request,
      seeder,
    }) => {
      const spRes = await apiJson<{ readonly space: { readonly id: string } }>(
        request,
        "POST",
        "/api/v1/spaces",
        {
          data: { name: `413 Chaos ${uniqueSuffix("sp")}`, icon: "book" },
        },
      );
      expect(spRes.status).toBe(201);
      const spaceId = spRes.body.space.id;
      seeder.trackSpace(spaceId);

      // Real-browser HTTP 413 push batch-halving resilience across 2 separate doc partitions
      const doc1Title = `413 Batch Doc One ${uniqueSuffix("d1")}`;
      const doc2Title = `413 Batch Doc Two ${uniqueSuffix("d2")}`;
      const doc1 = await seeder.createDocument({
        spaceId,
        kind: "article",
        title: doc1Title,
        contentMarkdown: "# Doc One\n\nBaseline one.",
      });
      const doc2 = await seeder.createDocument({
        spaceId,
        kind: "article",
        title: doc2Title,
        contentMarkdown: "# Doc Two\n\nBaseline two.",
      });
      expect(
        (await apiJson(request, "PATCH", `/api/v1/documents/${doc1.id}`, { data: { pinned: true } })).status,
      ).toBe(200);
      expect(
        (await apiJson(request, "PATCH", `/api/v1/documents/${doc2.id}`, { data: { pinned: true } })).status,
      ).toBe(200);

      await resetClientAppearanceAndLocale(page);
      await page.goto(`/docs/${doc1.id}?mode=edit`, { waitUntil: "domcontentloaded" });
      await waitForReplicaReady(page);

      const sidebarDoc2Link = page.getByRole("link", { name: doc2Title }).first();
      if ((await sidebarDoc2Link.count()) > 0 && (await sidebarDoc2Link.isVisible())) {
        await sidebarDoc2Link.click();
      } else {
        await page.goto(`/docs/${doc2.id}?mode=edit`, { waitUntil: "domcontentloaded" });
      }
      const editor = page.locator(".ProseMirror[contenteditable='true']").first();
      await expect(editor).toContainText("Baseline two.", { timeout: 15_000 });
      await waitForReplicaReady(page);
      await waitForTwoFrames(page);

      // Offline edits on two distinct doc partitions create a >=2 mutation outbox batch
      await context.setOffline(true);
      await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);

      const m2Marker = `HALVE-DOC2-${uniqueSuffix("m2")}`;
      await editor.locator("p").last().click();
      await expect(editor).toBeFocused();
      await page.keyboard.press("End");
      await page.keyboard.press("Enter");
      await page.keyboard.insertText(m2Marker);
      await page.keyboard.press(`${MOD_KEY}+s`);
      await expect
        .poll(async () => {
          const sqlite = await inspectSyncSqlite(page);
          return sqlite.outboxMutations.some(
            (m) =>
              m.entityId === doc2.id &&
              (m.opKind === "prose.patch" || m.opKind === "object.upsert"),
          );
        })
        .toBe(true);
      await expectOfflinePendingSyncPill(page);

      const navDoc1 = page.getByRole("link", { name: doc1Title }).first();
      await expect(navDoc1).toBeVisible();
      await navDoc1.click();
      await expect(editor).toContainText("Baseline one.", { timeout: 15_000 });
      await waitForTwoFrames(page);

      const m1Marker = `HALVE-DOC1-${uniqueSuffix("m1")}`;
      await editor.locator("p").last().click();
      await expect(editor).toBeFocused();
      await page.keyboard.press("End");
      await page.keyboard.press("Enter");
      await page.keyboard.insertText(m1Marker);
      await page.keyboard.press(`${MOD_KEY}+s`);

      await expect
        .poll(async () => {
          const sqlite = await inspectSyncSqlite(page);
          return sqlite.outboxMutationCount;
        })
        .toBeGreaterThanOrEqual(2);

      const pushBatchSizes: number[] = [];
      let returned413 = false;
      await page.route("**/api/v1/sync/push", async (route) => {
        const postJson = route.request().postDataJSON() as {
          readonly mutations?: readonly unknown[];
        } | null;
        const size = postJson?.mutations?.length ?? 0;
        pushBatchSizes.push(size);
        if (size > 1) {
          returned413 = true;
          await route.fulfill({
            status: 413,
            contentType: "application/json",
            body: JSON.stringify({
              error: {
                code: "PAYLOAD_TOO_LARGE",
                message: "Simulated reverse-proxy 413 batch limit",
              },
            }),
          });
          return;
        }
        await route.fallback();
      });

      await context.setOffline(false);
      await page.evaluate(() => window.dispatchEvent(new Event("online")));

      await expect
        .poll(
          async () => {
            const [r1, r2] = await Promise.all([
              apiJson<{ readonly document: { readonly contentMarkdown: string } }>(
                request,
                "GET",
                `/api/v1/documents/${doc1.id}`,
              ),
              apiJson<{ readonly document: { readonly contentMarkdown: string } }>(
                request,
                "GET",
                `/api/v1/documents/${doc2.id}`,
              ),
            ]);
            return (
              r1.body.document.contentMarkdown.includes(m1Marker) &&
              r2.body.document.contentMarkdown.includes(m2Marker)
            );
          },
          { timeout: 25_000 },
        )
        .toBe(true);

      expect(returned413).toBe(true);
      expect(pushBatchSizes.some((n) => n === 1)).toBe(true);
      await page.unroute("**/api/v1/sync/push");
    });

    test("4b · Scope narrowing Mode C cvr_reconcile tombstones and live server TOKEN_REVOKED vs UNAUTHORIZED 401 layering", async ({
      request,
      seeder,
    }) => {
      const spKeepRes = await apiJson<{ readonly space: { readonly id: string } }>(
        request,
        "POST",
        "/api/v1/spaces",
        {
          data: { name: `CVR Keep ${uniqueSuffix("sp")}`, icon: "book" },
        },
      );
      const spDropRes = await apiJson<{ readonly space: { readonly id: string } }>(
        request,
        "POST",
        "/api/v1/spaces",
        {
          data: { name: `CVR Drop ${uniqueSuffix("sp")}`, icon: "book" },
        },
      );
      expect(spKeepRes.status).toBe(201);
      expect(spDropRes.status).toBe(201);
      const spKeepId = spKeepRes.body.space.id;
      const spDropId = spDropRes.body.space.id;
      seeder.trackSpace(spKeepId);
      seeder.trackSpace(spDropId);

      const docKeep = await seeder.createDocument({
        spaceId: spKeepId,
        kind: "article",
        title: `Keep Doc ${uniqueSuffix("d")}`,
        contentMarkdown: "# Keep",
      });
      const docDrop = await seeder.createDocument({
        spaceId: spDropId,
        kind: "article",
        title: `Drop Doc ${uniqueSuffix("d")}`,
        contentMarkdown: "# Drop",
      });

      const tokRes = await apiJson<{
        readonly token: { readonly id: string };
        readonly rawToken: string;
      }>(request, "POST", "/api/v1/tokens", {
        data: {
          name: `CVR Token ${uniqueSuffix("tok")}`,
          scope: {
            permission: "write",
            spaceIds: [spKeepId, spDropId],
            includeDescendants: true,
            denyHardDelete: true,
          } satisfies TokenScopePayload,
        },
      });
      expect(tokRes.status).toBe(201);
      const tokenId = tokRes.body.token.id;
      const rawToken = tokRes.body.rawToken;
      seeder.trackToken(tokenId);

      const clientId = `cli_cvr_${uniqueSuffix("c")}`;
      const bootPull = await apiJson<SyncPullResponse>(
        request,
        "POST",
        "/api/v1/sync/pull",
        {
          token: rawToken,
          data: {
            clientId,
            minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            mode: "bootstrap_full",
            lastSyncSeq: 0,
          },
        },
      );
      expect(bootPull.status).toBe(200);
      const visibleIds = new Set(bootPull.body.entries.map((e) => e.entityId));
      expect(visibleIds.has(spKeepId)).toBe(true);
      expect(visibleIds.has(spDropId)).toBe(true);

      // Narrow token scope to spKeepId only
      const narrowRes = await apiJson(request, "PATCH", `/api/v1/tokens/${tokenId}`, {
        data: {
          scope: {
            permission: "write",
            spaceIds: [spKeepId],
            includeDescendants: true,
            denyHardDelete: true,
          } satisfies TokenScopePayload,
        },
      });
      expect(narrowRes.status).toBe(200);

      // Mode C cvr_reconcile must emit root `del` tombstones for spDropId and docDrop.id
      const delIds = new Set<string>();
      let cvrCursor: string | null = null;
      do {
        const cvrRes: { readonly status: number; readonly body: SyncPullResponse } =
          await apiJson<SyncPullResponse>(
            request,
            "POST",
            "/api/v1/sync/pull",
            {
              token: rawToken,
              data: {
                clientId,
                minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
                maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
                mode: "cvr_reconcile",
                lastSyncSeq: bootPull.body.serverCurrentSeq,
                ...(cvrCursor
                  ? { cursor: cvrCursor }
                  : {
                      cvrRoots: {
                        roots: [
                          { entityType: "space", entityIds: [spKeepId, spDropId] },
                          { entityType: "document", entityIds: [docKeep.id, docDrop.id] },
                        ],
                      },
                    }),
              },
            },
          );
        expect(cvrRes.status).toBe(200);
        for (const entry of cvrRes.body.entries) {
          if (entry.op === "del") {
            delIds.add(entry.entityId);
          }
        }
        cvrCursor = cvrRes.body.hasMore ? cvrRes.body.nextCursor : null;
      } while (cvrCursor !== null);

      expect(delIds.has(spDropId)).toBe(true);
      expect(delIds.has(docDrop.id)).toBe(true);
      expect(delIds.has(spKeepId)).toBe(false);
      expect(delIds.has(docKeep.id)).toBe(false);

      // Revoke token and verify real server HTTP 401 distinction: TOKEN_REVOKED vs UNAUTHORIZED
      const revokeRes = await apiJson(
        request,
        "POST",
        `/api/v1/tokens/${tokenId}/revoke`,
      );
      expect(revokeRes.status).toBe(200);

      const revokedPullRes = await apiJson<{
        readonly error: { readonly code: string };
      }>(request, "POST", "/api/v1/sync/pull", {
        token: rawToken,
        data: {
          clientId,
          minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          mode: "delta",
          lastSyncSeq: bootPull.body.serverCurrentSeq,
        },
      });
      expect(revokedPullRes.status).toBe(401);
      expect(revokedPullRes.body.error.code).toBe("TOKEN_REVOKED");

      const unknownBearerRes = await apiJson<{
        readonly error: { readonly code: string };
      }>(request, "GET", `/api/v1/documents/${docKeep.id}`, {
        token: "ink_unknown_invalid_chaos_token",
      });
      expect(unknownBearerRes.status).toBe(401);
      expect(unknownBearerRes.body.error.code).toBe("UNAUTHORIZED");
    });

    test("4b-browser · Browser 401 SESSION_EXPIRED (preserves stores) vs real server TOKEN_REVOKED (wipes replica)", async ({
      browser,
      baseURL,
      page,
      request,
      seeder,
    }) => {
      test.setTimeout(90_000);
      const spKeepRes = await apiJson<{ readonly space: { readonly id: string } }>(
        request,
        "POST",
        "/api/v1/spaces",
        {
          data: { name: `Browser 401 ${uniqueSuffix("sp")}`, icon: "book" },
        },
      );
      expect(spKeepRes.status).toBe(201);
      const spKeepId = spKeepRes.body.space.id;
      seeder.trackSpace(spKeepId);

      const tokRes = await apiJson<{
        readonly token: { readonly id: string };
        readonly rawToken: string;
      }>(request, "POST", "/api/v1/tokens", {
        data: {
          name: `Revoked Browser Token ${uniqueSuffix("tok")}`,
          scope: {
            permission: "write",
            spaceIds: [spKeepId],
            includeDescendants: true,
            denyHardDelete: true,
          } satisfies TokenScopePayload,
        },
      });
      expect(tokRes.status).toBe(201);
      seeder.trackToken(tokRes.body.token.id);
      expect((await apiJson(request, "POST", `/api/v1/tokens/${tokRes.body.token.id}/revoke`)).status).toBe(200);
      const rawToken = tokRes.body.rawToken;

      // Browser check 1: 401 SESSION_EXPIRED pauses gracefully while PRESERVING SQLite replica & outbox
      await resetClientAppearanceAndLocale(page);
      await page.goto("/", { waitUntil: "domcontentloaded" });
      await waitForReplicaReady(page);
      await expect(page.getByTestId("sync-status-pill")).toHaveAttribute("data-sync-quiet", "true", {
        timeout: 20_000,
      });
      const sqliteBeforeExpired = await inspectSyncSqlite(page);
      expect(sqliteBeforeExpired.entries.length).toBeGreaterThan(0);
      expect(sqliteBeforeExpired.replicaEntityCount).toBeGreaterThan(0);

      await page.route("**/api/v1/sync/**", async (route) => {
        await route.fulfill({
          status: 401,
          contentType: "application/json",
          body: JSON.stringify({
            error: { code: "SESSION_EXPIRED", message: "Session expired in chaos probe" },
          }),
        });
      });
      const expiredBanner = page.locator(
        '[data-testid="global-status-banner"][data-banner-kind="auth_expired"]',
      );
      if ((await expiredBanner.count()) === 0) {
        await page.getByTestId("sync-status-pill").click();
        await expect(page.getByTestId("sync-status-popover")).toBeVisible();
        const syncNowBtn = page.getByRole("button", { name: /立即同步|Sync now/i });
        await expect(syncNowBtn).toBeEnabled({ timeout: 10_000 });
        await syncNowBtn.click();
      }
      await expect(expiredBanner).toBeVisible({
        timeout: 15_000,
      });
      const sqliteAfterExpired = await inspectSyncSqlite(page);
      expect(sqliteAfterExpired.entries.length).toBeGreaterThan(0);
      expect(sqliteAfterExpired.replicaEntityCount).toBeGreaterThan(0);
      await page.unroute("**/api/v1/sync/**");

      // Browser check 2: real server 401 TOKEN_REVOKED (forwarded revoked Bearer header) physically wipes OPFS/IDB/CacheStorage
      // Use a fresh browser context so this tab holds Web Locks Leader independently of Tab 1.
      const revokedContext = await browser.newContext({
        ...(baseURL ? { baseURL } : {}),
        locale: "zh-CN",
      });
      try {
        const revokedPage = await revokedContext.newPage();
        await resetClientAppearanceAndLocale(revokedPage);
        await revokedPage.goto("/", { waitUntil: "domcontentloaded" });
        await waitForReplicaReady(revokedPage);
        await expect(revokedPage.getByTestId("sync-status-pill")).toHaveAttribute(
          "data-sync-quiet",
          "true",
          { timeout: 20_000 },
        );

        await revokedPage.route("**/api/v1/sync/**", async (route) => {
          const headers = { ...route.request().headers(), authorization: `Bearer ${rawToken}` };
          await route.continue({ headers });
        });
        const revokedBanner = revokedPage.locator(
          '[data-testid="global-status-banner"][data-banner-kind="auth_revoked"]',
        );
        if ((await revokedBanner.count()) === 0) {
          await revokedPage.getByTestId("sync-status-pill").click();
          await expect(revokedPage.getByTestId("sync-status-popover")).toBeVisible();
          const revokedSyncNowBtn = revokedPage.getByRole("button", {
            name: /立即同步|Sync now/i,
          });
          await expect(revokedSyncNowBtn).toBeEnabled({ timeout: 10_000 });
          await revokedSyncNowBtn.click();
        }
        await expect(revokedBanner).toBeVisible({
          timeout: 15_000,
        });

        await expect
          .poll(async () => {
            const sqlite = await inspectSyncSqlite(revokedPage);
            const physical = await inspectPhysicalBrowserStorage(revokedPage);
            const opfsLeftovers = [
              ...physical.opfsRootEntries.filter((n) => n.startsWith("inkade-")),
              ...physical.opfsBlobFiles.map((f) => f.path),
            ];
            const idbLeftovers = physical.idbNames.filter(
              (n) =>
                n.startsWith("inkade_replica_") ||
                n.startsWith("inkade_outbox_") ||
                n.startsWith("inkade-idb-") ||
                n.startsWith("inkade-blobs-"),
            );
            const cacheLeftovers = physical.cacheNames.filter((n) => n.startsWith("inkade-att-"));
            return (
              sqlite.replicaEntityCount === 0 &&
              sqlite.outboxMutationCount === 0 &&
              opfsLeftovers.length === 0 &&
              idbLeftovers.length === 0 &&
              cacheLeftovers.length === 0
            );
          }, { timeout: 20_000 })
          .toBe(true);
        await revokedPage.unroute("**/api/v1/sync/**");
      } finally {
        await revokedContext.close();
      }
    });

    test("4c · Stale sync_epoch triggers rebootstrapRequired epoch_mismatch", async ({
      request,
    }) => {
      const bootRes = await apiJson<SyncPullResponse>(
        request,
        "POST",
        "/api/v1/sync/pull",
        {
          data: {
            clientId: `cli_epoch_${uniqueSuffix("e")}`,
            minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            mode: "bootstrap_hot",
            lastSyncSeq: 0,
          },
        },
      );
      expect(bootRes.status).toBe(200);
      expect(bootRes.body.syncEpoch.length).toBeGreaterThan(0);

      const staleDeltaRes = await apiJson<SyncPullResponse>(
        request,
        "POST",
        "/api/v1/sync/pull",
        {
          data: {
            clientId: `cli_epoch_${uniqueSuffix("e2")}`,
            minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            mode: "delta",
            lastSyncSeq: bootRes.body.serverCurrentSeq,
            lastSyncEpoch: "evt_stale_epoch_000000000000",
          },
        },
      );
      expect(staleDeltaRes.status).toBe(200);
      expect(staleDeltaRes.body.rebootstrapRequired).toBe(true);
      expect(staleDeltaRes.body.rebootstrapReason).toBe("epoch_mismatch");
    });

    test("4d · /settings?section=sync renders truthful SQLite SyncEngine state (zero inkade-yjs:) and rebuild confirmation resets Replica Zone without touching Outbox Zone", async ({
      page,
      context,
      request,
      seeder,
    }) => {
      const spRes = await apiJson<{ readonly space: { readonly id: string } }>(
        request,
        "POST",
        "/api/v1/spaces",
        {
          data: { name: `Settings Chaos ${uniqueSuffix("sp")}`, icon: "book" },
        },
      );
      expect(spRes.status).toBe(201);
      seeder.trackSpace(spRes.body.space.id);

      const doc = await seeder.createDocument({
        spaceId: spRes.body.space.id,
        kind: "article",
        title: `SelfHeal Doc ${uniqueSuffix("sh")}`,
        contentMarkdown: "# Self Heal Test\n\nInitial baseline.",
      });

      await resetClientAppearanceAndLocale(page);
      await page.goto(`/docs/${doc.id}?mode=edit`, { waitUntil: "domcontentloaded" });
      await waitForReplicaReady(page);

      const editor = page.locator(".ProseMirror[contenteditable='true']").first();
      await expect(editor).toContainText("Initial baseline.", { timeout: 20_000 });
      await waitForTwoFrames(page);

      // Go offline and stage a real pending mutation inside SQLite Outbox Zone
      await context.setOffline(true);
      await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);

      const pendingMarker = `PRESERVE-ACROSS-REPLICA-RESET-${uniqueSuffix("r")}`;
      await editor.locator("p").last().click();
      await expect(editor).toBeFocused();
      await page.keyboard.press("End");
      await page.keyboard.press("Enter");
      await page.keyboard.insertText(pendingMarker);
      await page.keyboard.press(`${MOD_KEY}+s`);

      await expect
        .poll(async () => {
          const sqlite = await inspectSyncSqlite(page);
          expect(JSON.stringify(sqlite)).not.toContain(pendingMarker);
          return sqlite.outboxMutations.some(
            (m) =>
              m.entityId === doc.id &&
              (m.opKind === "prose.patch" || m.opKind === "object.upsert"),
          );
        })
        .toBe(true);
      await expectOfflinePendingSyncPill(page);

      // Navigate in-app via SyncStatusPill -> Sync Settings while offline
      await page.getByTestId("sync-status-pill").click();
      await expect(page.getByTestId("sync-status-popover")).toBeVisible();
      await page.getByRole("button", { name: /同步设置|Sync settings/i }).click();

      await page.locator('[data-setting-id="sync-diagnostics"] button[aria-expanded]').click();
      await expect(page.getByTestId("sync-engine-phase")).toBeVisible({ timeout: 15_000 });
      await expect(page.getByTestId("sync-engine-namespace")).toBeVisible();
      await expect(page.getByTestId("sync-engine-seq")).toBeVisible();

      // Zero inkade-yjs: and zero legacy inkade_replica_/inkade_outbox_ references in UI, localStorage, OPFS, and IndexedDB
      const bodyText = await page.locator("body").innerText();
      expect(bodyText).not.toContain("inkade-yjs:");
      const lsLeak = await page.evaluate(() =>
        Object.keys(window.localStorage).some((k) => {
          const v = window.localStorage.getItem(k) ?? "";
          return k.includes("inkade-yjs:") || v.includes("inkade-yjs:");
        }),
      );
      expect(lsLeak).toBe(false);
      const sqliteBefore = await inspectSyncSqlite(page);
      const physicalBefore = await inspectPhysicalBrowserStorage(page);
      expect(physicalBefore.idbNames.some((n) => n.includes("inkade-yjs:"))).toBe(false);
      expect(
        physicalBefore.idbNames.some(
          (n) => n.startsWith("inkade_replica_") || n.startsWith("inkade_outbox_"),
        ),
      ).toBe(false);
      expect(sqliteBefore.entries.length).toBeGreaterThan(0);
      expect(sqliteBefore.replicaEntityCount).toBeGreaterThan(0);
      expect(sqliteBefore.outboxMutationCount).toBeGreaterThan(0);

      // Standard destructive action: expand advanced maintenance, open rebuild confirmation, then wipe ONLY Replica Zone
      const maintenanceToggle = page.locator('[data-testid="sync-advanced-maintenance"] button[aria-expanded]');
      await expect(maintenanceToggle).toBeVisible();
      if ((await maintenanceToggle.getAttribute("aria-expanded")) !== "true") {
        await maintenanceToggle.click();
        await expect(maintenanceToggle).toHaveAttribute("aria-expanded", "true");
      }
      await page.getByRole("button", { name: "立即重建副本" }).click();
      const rebuildConfirm = page.getByTestId("sync-rebuild-confirm");
      await expect(rebuildConfirm).toBeVisible();
      const rebuildBtn = rebuildConfirm.getByRole("button", { name: "重建副本", exact: true });
      await expect(rebuildBtn).toBeDisabled();
      await rebuildConfirm.getByRole("checkbox", { name: /我已了解上述待处理项影响/ }).click();
      await expect(rebuildBtn).toBeEnabled();
      await rebuildBtn.click();

      await expect
        .poll(
          async () => {
            const sqlite = await inspectSyncSqlite(page);
            return (
              sqlite.replicaEntityCount === 0 &&
              sqlite.replicaMeta.every((m) => m.lastSeq === 0)
            );
          },
          { timeout: 10_000 },
        )
        .toBe(true);

      // Assert Outbox Zone survived the replica reset intact
      const sqliteAfterReset = await inspectSyncSqlite(page);
      expect(sqliteAfterReset.outboxMutationCount).toBeGreaterThan(0);
      expect(JSON.stringify(sqliteAfterReset)).not.toContain(pendingMarker);
      expect(
        sqliteAfterReset.outboxMutations.some(
          (m) =>
            m.entityId === doc.id &&
            (m.opKind === "prose.patch" || m.opKind === "object.upsert"),
        ),
      ).toBe(true);

      // Reconnect and confirm survived outbox mutation still pushes & converges cleanly
      await context.setOffline(false);
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
      await expect
        .poll(
          async () => {
            const remote = await apiJson<{
              readonly document: { readonly contentMarkdown: string };
            }>(request, "GET", `/api/v1/documents/${doc.id}`);
            return remote.body.document.contentMarkdown.includes(pendingMarker);
          },
          { timeout: 25_000 },
        )
        .toBe(true);
    });

    test("4e · Dual-tab Web Locks leader failover recovers cleanly without wedged SQLite/OPFS locks", async ({
      page,
      context,
      request,
      seeder,
    }) => {
      const spRes = await apiJson<{ readonly space: { readonly id: string } }>(
        request,
        "POST",
        "/api/v1/spaces",
        {
          data: { name: `Leader Chaos ${uniqueSuffix("sp")}`, icon: "book" },
        },
      );
      expect(spRes.status).toBe(201);
      seeder.trackSpace(spRes.body.space.id);

      const doc = await seeder.createDocument({
        spaceId: spRes.body.space.id,
        kind: "article",
        title: `Failover Doc ${uniqueSuffix("fo")}`,
        contentMarkdown: "# Failover Doc\n\nInitial content.",
      });

      await resetClientAppearanceAndLocale(page);
      await page.goto("/", { waitUntil: "domcontentloaded" });
      await waitForReplicaReady(page);

      const page2 = await context.newPage();
      await resetClientAppearanceAndLocale(page2);
      await page2.goto("/", { waitUntil: "domcontentloaded" });
      await waitForReplicaReady(page2);

      // Determine which tab holds Web Locks Leader and assert the sibling is Follower
      let leaderPage = page;
      let followerPage = page2;
      await expect
        .poll(async () => {
          const [t1, t2] = await Promise.all([
            readPopoverRoleText(page),
            readPopoverRoleText(page2),
          ]);
          const p1Leader = t1.includes("主标签页");
          const p2Leader = t2.includes("主标签页");
          const p1Follower = t1.includes("从标签页");
          const p2Follower = t2.includes("从标签页");
          if (p1Leader && p2Follower) {
            leaderPage = page;
            followerPage = page2;
            return "1->2";
          }
          if (p2Leader && p1Follower) {
            leaderPage = page2;
            followerPage = page;
            return "2->1";
          }
          return "settling";
        })
        .not.toBe("settling");

      // Close Leader tab and confirm Follower promotes automatically
      await leaderPage.close();

      await expect
        .poll(async () => {
          const txt = await readPopoverRoleText(followerPage);
          return txt.includes("主标签页");
        })
        .toBe(true);

      // Exercise offline write -> reconnect sync on promoted Leader tab to verify zero wedged SQLite locks
      await followerPage.goto(`/docs/${doc.id}?mode=edit`, { waitUntil: "domcontentloaded" });
      const editor = followerPage.locator(".ProseMirror[contenteditable='true']").first();
      await expect(editor).toContainText("Initial content.", { timeout: 20_000 });
      await waitForReplicaReady(followerPage);
      await waitForTwoFrames(followerPage);

      await context.setOffline(true);
      await expect.poll(() => followerPage.evaluate(() => navigator.onLine)).toBe(false);

      const failoverMarker = `FAILOVER-SYNC-${uniqueSuffix("fo")}`;
      await editor.locator("p").last().click();
      await expect(editor).toBeFocused();
      await followerPage.keyboard.press("End");
      await followerPage.keyboard.press("Enter");
      await followerPage.keyboard.insertText(failoverMarker);
      await followerPage.keyboard.press(`${MOD_KEY}+s`);

      await expect
        .poll(async () => {
          const sqlite = await inspectSyncSqlite(followerPage);
          return sqlite.outboxMutations.some(
            (m) =>
              m.entityId === doc.id &&
              (m.opKind === "prose.patch" || m.opKind === "object.upsert"),
          );
        })
        .toBe(true);

      await context.setOffline(false);
      await followerPage.evaluate(() => window.dispatchEvent(new Event("online")));

      await expect
        .poll(
          async () => {
            const remote = await apiJson<{
              readonly document: { readonly contentMarkdown: string };
            }>(request, "GET", `/api/v1/documents/${doc.id}`);
            return remote.body.document.contentMarkdown.includes(failoverMarker);
          },
          { timeout: 25_000 },
        )
        .toBe(true);
    });
  });
});
