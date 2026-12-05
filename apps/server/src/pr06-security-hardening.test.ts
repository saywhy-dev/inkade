import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import { zipSync } from "fflate";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import {
  Awareness,
  encodeAwarenessUpdate,
} from "y-protocols/awareness";
import { writeUpdate } from "y-protocols/sync";
import * as Y from "yjs";
import {
  asSpaceId,
  asWorkspaceId,
  InkadeError,
  type DocumentAsset,
  type InkadeEvent,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient, InkadeApiError, subscribeInkadeEvents } from "@inkade/sdk";
import { createInkadeApp } from "./app.ts";
import {
  createPinnedFetchForTransport,
  createSafeFetchTransport,
  pinnedNodeFetch,
  safeFetchExternal,
} from "./lib/ssrf-fetch.ts";
import { isEventVisibleToScope } from "./realtime/sse-hub.ts";
import {
  encodeYjsSyncMessage,
  YJS_MSG_AWARENESS,
  YJS_MSG_SYNC_STEP_2,
} from "./realtime/yjs-sync.ts";
import { rollbackSpaceEntriesInTx } from "./services/audit-rollback/space-entries.ts";
import type { Principal } from "./types.ts";
import { cleanupAllTestServers, startTestServer } from "./test/harness.ts";

const extraCleanups: Array<() => void> = [];

async function startNonBlockingWsServer() {
  const tempDir = mkdtempSync(join(tmpdir(), "inkade-pr06-yjs-"));
  const instance = createInkadeApp({
    dbPath: join(tempDir, "inkade.db"),
    dataDir: tempDir,
    localAutoAuth: true,
    authSecret: "test-secret-key-for-inkade-test-suite-32bytes",
  });
  await instance.ready;
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req, bunServer) => instance.fetch(req, bunServer),
    websocket: instance.websocket,
    idleTimeout: 30,
  });
  extraCleanups.push(() => {
    void server.stop(true);
    instance.close();
    rmSync(tempDir, { recursive: true, force: true });
  });
  return {
    baseUrl: `http://127.0.0.1:${server.port}`,
    instance,
  };
}

afterEach(async () => {
  await cleanupAllTestServers();
  while (extraCleanups.length > 0) {
    extraCleanups.pop()?.();
  }
});

function buildMinimalPdf(bodyText = "PR-06 Security PDF"): Uint8Array {
  const objects = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>\nendobj\n",
    `4 0 obj\n<< /Length ${bodyText.length + 30} >>\nstream\nBT /F1 12 Tf 72 720 Td (${bodyText}) Tj ET\nendstream\nendobj\n`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, "utf8"));
    pdf += obj;
  }
  const xrefPos = Buffer.byteLength(pdf, "utf8");
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]!).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

function decodeYjsFrame(bytes: Uint8Array): { readonly msgType: number; readonly payload: Uint8Array } | null {
  try {
    const dec = decoding.createDecoder(bytes);
    const msgType = decoding.readVarUint(dec);
    const payload = decoding.readVarUint8Array(dec);
    return { msgType, payload };
  } catch {
    return null;
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await Bun.sleep(15);
  }
  throw new Error(`Timed out after ${timeoutMs}ms`);
}

async function expectApiError(
  promise: Promise<unknown>,
  expectedStatus: number,
  expectedCode?: string,
): Promise<void> {
  let caught: unknown = null;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(InkadeApiError);
  const apiErr = caught as InkadeApiError;
  expect(apiErr.status).toBe(expectedStatus);
  if (expectedCode) {
    expect(apiErr.code).toBe(expectedCode);
  }
}

describe("PR-06 — Security Hardening", () => {
  test("1. batchRollback enforces space delete scope & denyHardDelete fail-closed", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-pr06-rollback-" });
    const adminSdk = createInkadeClient({ baseUrl });

    const notionZip = zipSync({
      "RestrictedFolder/Tracker.csv": new TextEncoder().encode("Name,Owner\nItem1,Euan\n"),
      "RestrictedFolder/Note.md": new TextEncoder().encode("# Imported Note\nContent."),
    });
    const committed = await adminSdk.importHub.commit({
      format: "notion",
      filename: "import.zip",
      payloadBase64: Buffer.from(notionZip).toString("base64"),
      targetSpaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
    });

    expect(committed.createdSpaceIds.length).toBeGreaterThanOrEqual(1);
    const createdSpaceId = committed.createdSpaceIds[0]!;

    const { rawToken: readToken } = await adminSdk.tokens.create({
      name: "rollback-read",
      scope: {
        permission: "read",
        spaceIds: "*",
        includeDescendants: true,
        denyHardDelete: false,
      },
    });
    const { rawToken: writeToken } = await adminSdk.tokens.create({
      name: "rollback-write-no-admin",
      scope: {
        permission: "write",
        spaceIds: "*",
        includeDescendants: true,
        denyHardDelete: false,
      },
    });
    const { rawToken: wrongSpaceAdminToken } = await adminSdk.tokens.create({
      name: "rollback-wrong-space-admin",
      scope: {
        permission: "admin",
        spaceIds: [DEFAULT_SPACE_IDS.inbox],
        includeDescendants: true,
        denyHardDelete: false,
      },
    });
    const { rawToken: denyHardDeleteAdminToken } = await adminSdk.tokens.create({
      name: "rollback-admin-deny-hard-delete",
      scope: {
        permission: "admin",
        spaceIds: "*",
        includeDescendants: true,
        denyHardDelete: true,
      },
    });

    for (const [token, code] of [
      [readToken, "FORBIDDEN"],
      [writeToken, "FORBIDDEN"],
      [wrongSpaceAdminToken, "FORBIDDEN"],
      [denyHardDeleteAdminToken, "HARD_DELETE_BLOCKED"],
    ] as const) {
      const sdk = createInkadeClient({ baseUrl, token });
      await expectApiError(
        sdk.auditLogs.rollbackBatch(committed.batchId, { force: true }),
        403,
        code,
      );
    }

    // Space and schema must remain completely intact after rejected rollbacks
    const spaceStillExists = await adminSdk.spaces.get(createdSpaceId);
    expect(spaceStillExists.id).toBe(createdSpaceId);

    // Direct call to rollbackSpaceEntriesInTx also fails closed for unauthorized principals
    const batchEntries = await instance.repos.audit.listAuditLogsByBatch(
      asWorkspaceId("ws_default"),
      committed.batchId,
    );
    const spaceEntries = batchEntries.filter(
      (e) => e.action === "import.space.create" || e.action === "import.schema.update",
    );
    const nonAdminPrincipal: Principal = {
      kind: "token",
      tokenId: "tok_test" as never,
      tokenName: "non-admin",
      workspaceId: asWorkspaceId("ws_default"),
      scope: {
        permission: "write",
        spaceIds: "*",
        includeDescendants: true,
        denyHardDelete: false,
      },
      actorType: "agent",
      actorId: "tok_test" as never,
    };
    let directErr: unknown = null;
    try {
      await instance.repos.tx.runInTx(() =>
        rollbackSpaceEntriesInTx(
          {
            tx: instance.repos.tx,
            auditRepo: instance.repos.audit,
            documentRepo: instance.repos.document,
            revisionLinkRepo: instance.repos.revisionLink,
            spaceRepo: instance.repos.space,
            propertySchemaRepo: instance.repos.propertySchema,
            auditService: instance.services.audit,
            documentService: instance.services.document,
            outlineService: instance.services.outline,
            sseHub: instance.sseHub,
          },
          nonAdminPrincipal,
          undefined,
          { batchId: committed.batchId, entries: spaceEntries },
        ),
      );
    } catch (err) {
      directErr = err;
    }
    expect(directErr).toBeInstanceOf(InkadeError);
    expect((directErr as InkadeError).code).toBe("FORBIDDEN");

    // Workspace admin with denyHardDelete: false succeeds cleanly
    const ownerRolled = await adminSdk.auditLogs.rollbackBatch(committed.batchId, { force: true });
    expect(ownerRolled.deletedSpaceIds).toContain(createdSpaceId);
  });

  test("2. PdfService fails closed when companionDocumentId is null or trashed", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-pr06-pdf-" });
    const adminSdk = createInkadeClient({ baseUrl });
    const pdfBytes = buildMinimalPdf("Confidential Orphan PDF");

    // Create an orphan PDF attachment + documentAsset with companionDocumentId === null
    const adminPrincipal: Principal = {
      kind: "user",
      userId: "usr_local_owner" as never,
      workspaceId: asWorkspaceId("ws_default"),
      scope: {
        permission: "admin",
        spaceIds: "*",
        includeDescendants: true,
        denyHardDelete: false,
      },
      actorType: "human",
      actorId: "usr_local_owner" as never,
    };
    const orphanAttachment = await instance.services.attachment.uploadAttachment(adminPrincipal, {
      documentId: null,
      filename: "orphan-secret.pdf",
      mimeType: "application/pdf",
      bytes: pdfBytes,
    });
    const orphanAsset = await instance.repos.attachment.createDocumentAsset(
      asWorkspaceId("ws_default"),
      {
        attachmentId: orphanAttachment.attachment.id,
        companionDocumentId: null,
        assetKind: "pdf",
        pageCount: 1,
        annotations: [
          {
            id: "ann_existing",
            page: 1,
            rects: [{ x: 0.1, y: 0.1, width: 0.2, height: 0.05 }],
            quote: "Secret quote",
            color: "amber",
            noteNodeId: null,
            noteDocumentId: null,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
        ],
        extractedPages: [{ page: 1, text: "Confidential Orphan PDF" }],
      },
    );

    // Also create a trashed-companion PDF asset in research space
    const researchUpload = await adminSdk.pdf.upload({
      file: new Blob([new Uint8Array(pdfBytes)], { type: "application/pdf" }),
      filename: "trashed-doc.pdf",
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
    });
    await adminSdk.documents.trash(researchUpload.document.id);

    const { rawToken: scopedWriteToken } = await adminSdk.tokens.create({
      name: "pdf-scoped-write",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const scopedSdk = createInkadeClient({ baseUrl, token: scopedWriteToken });

    // Scoped token must NOT see orphan or trashed PDF assets in list
    const listRes = await fetch(`${baseUrl}/api/v1/pdf-assets`, {
      headers: { authorization: `Bearer ${scopedWriteToken}` },
    });
    expect(listRes.status).toBe(200);
    const listedByScoped = ((await listRes.json()) as { assets: DocumentAsset[] }).assets;
    expect(listedByScoped.some((a) => a.id === orphanAsset.id)).toBe(false);
    expect(listedByScoped.some((a) => a.id === researchUpload.asset.id)).toBe(false);

    // Scoped token must fail closed on read, download, annotate, update, delete, and distill
    const getOrphanRes = await fetch(`${baseUrl}/api/v1/pdf-assets/${orphanAsset.id}`, {
      headers: { authorization: `Bearer ${scopedWriteToken}` },
    });
    expect(getOrphanRes.status).toBe(403);
    const dlRes = await fetch(`${baseUrl}/api/v1/pdf-assets/${orphanAsset.id}/file`, {
      headers: { authorization: `Bearer ${scopedWriteToken}` },
    });
    expect(dlRes.status).toBe(403);

    await expectApiError(
      scopedSdk.pdf.createAnnotation(orphanAsset.id, {
        page: 1,
        rects: [{ x: 0.1, y: 0.2, width: 0.3, height: 0.05 }],
        quote: "Injected annotation",
        createCompanionNode: false,
      }),
      403,
      "FORBIDDEN",
    );
    await expectApiError(
      scopedSdk.pdf.updateAnnotation(orphanAsset.id, "ann_existing", { color: "blue" }),
      403,
      "FORBIDDEN",
    );
    await expectApiError(
      scopedSdk.pdf.deleteAnnotation(orphanAsset.id, "ann_existing"),
      403,
      "FORBIDDEN",
    );
    await expectApiError(
      scopedSdk.pdf.distillPage(orphanAsset.id, { page: 1 }),
      403,
      "FORBIDDEN",
    );

    // Trashed companion PDF must also fail closed for scoped token (404 NOT_FOUND)
    const getTrashedRes = await fetch(`${baseUrl}/api/v1/pdf-assets/${researchUpload.asset.id}`, {
      headers: { authorization: `Bearer ${scopedWriteToken}` },
    });
    expect(getTrashedRes.status).toBe(404);
    const trashedDlRes = await fetch(`${baseUrl}/api/v1/pdf-assets/${researchUpload.asset.id}/file`, {
      headers: { authorization: `Bearer ${scopedWriteToken}` },
    });
    expect(trashedDlRes.status).toBe(404);

    // Workspace admin retains access to orphan PDF assets (consistent with AttachmentService)
    const adminListRes = await fetch(`${baseUrl}/api/v1/pdf-assets`);
    expect(adminListRes.status).toBe(200);
    const adminListed = ((await adminListRes.json()) as { assets: DocumentAsset[] }).assets;
    expect(adminListed.some((a) => a.id === orphanAsset.id)).toBe(true);
    expect(adminListed.some((a) => a.id === researchUpload.asset.id)).toBe(false);
    const adminAssetRes = await fetch(`${baseUrl}/api/v1/pdf-assets/${orphanAsset.id}`);
    expect(adminAssetRes.status).toBe(200);
    const adminDlRes = await fetch(`${baseUrl}/api/v1/pdf-assets/${orphanAsset.id}/file`);
    expect(adminDlRes.status).toBe(200);
  });

  test("3. SSE preferences events never broadcast principalKey to foreign subscribers", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-pr06-prefs-sse-" });
    const ownerSdk = createInkadeClient({ baseUrl });

    const { token: tokenARecord, rawToken: tokenA } = await ownerSdk.tokens.create({
      name: "prefs-agent-a",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const { rawToken: tokenB } = await ownerSdk.tokens.create({
      name: "prefs-agent-b",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.daily],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });

    const tokenASdk = createInkadeClient({ baseUrl, token: tokenA });
    const ownerEvents: InkadeEvent[] = [];
    const tokenAEvents: InkadeEvent[] = [];
    const tokenBEvents: InkadeEvent[] = [];

    const subOwner = subscribeInkadeEvents({ baseUrl }, { onEvent: (e) => ownerEvents.push(e) });
    const subA = subscribeInkadeEvents(
      { baseUrl, token: tokenA },
      { onEvent: (e) => tokenAEvents.push(e) },
    );
    const subB = subscribeInkadeEvents(
      { baseUrl, token: tokenB },
      { onEvent: (e) => tokenBEvents.push(e) },
    );

    try {
      await Bun.sleep(80);
      await ownerSdk.preferences.update({ tasks: { viewMode: "board" } });
      await waitFor(() =>
        ownerEvents.some((e) => e.type === "entity.changed" && e.payload.entity === "preferences"),
      );
      await Bun.sleep(60);

      // Owner receives its own preferences invalidation event without entityId principalKey
      const ownerPrefEvents = ownerEvents.filter(
        (e): e is InkadeEvent<"entity.changed"> =>
          e.type === "entity.changed" && e.payload.entity === "preferences",
      );
      expect(ownerPrefEvents).toHaveLength(1);
      expect(ownerPrefEvents[0]!.payload.entityId).toBeUndefined();

      // Foreign tokens A and B must NEVER receive owner's preferences event or principalKey
      expect(
        tokenAEvents.some((e) => e.type === "entity.changed" && e.payload.entity === "preferences"),
      ).toBe(false);
      expect(
        tokenBEvents.some((e) => e.type === "entity.changed" && e.payload.entity === "preferences"),
      ).toBe(false);

      // Token A updates its own preferences -> only Token A receives it
      await tokenASdk.preferences.update({ threads: { viewMode: "conflicts" } });
      await waitFor(() =>
        tokenAEvents.some((e) => e.type === "entity.changed" && e.payload.entity === "preferences"),
      );
      await Bun.sleep(60);

      const tokenAPrefEvents = tokenAEvents.filter(
        (e): e is InkadeEvent<"entity.changed"> =>
          e.type === "entity.changed" && e.payload.entity === "preferences",
      );
      expect(tokenAPrefEvents).toHaveLength(1);
      expect(tokenAPrefEvents[0]!.payload.entityId).toBeUndefined();
      expect(ownerEvents.filter((e) => e.type === "entity.changed" && e.payload.entity === "preferences")).toHaveLength(1);
      expect(
        tokenBEvents.some((e) => e.type === "entity.changed" && e.payload.entity === "preferences"),
      ).toBe(false);

      // Last-Event-ID replay must also isolate preferences events per principal
      const missed = instance.sseHub.getEventsSince(0, asWorkspaceId("ws_default"));
      const visibleToB = await instance.sseHub.filterEventsForScope(
        missed,
        asWorkspaceId("ws_default"),
        { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
        { tokenId: "tok_other" as never, userId: null, embedSessionId: null },
      );
      expect(
        visibleToB.some((e) => e.type === "entity.changed" && e.payload.entity === "preferences"),
      ).toBe(false);

      // Legacy entityId principalKey is also gated by isEventVisibleToScope
      const legacyEvent = {
        seq: 99,
        eventId: "evt_legacy" as never,
        workspaceId: asWorkspaceId("ws_default"),
        spaceId: null,
        actorType: "agent" as const,
        timestamp: new Date().toISOString(),
        type: "entity.changed" as const,
        payload: {
          entity: "preferences" as const,
          action: "updated" as const,
          entityId: `token:${tokenARecord.id}`,
        },
      };
      expect(
        isEventVisibleToScope(
          legacyEvent,
          { permission: "write", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
          [],
          { tokenId: tokenARecord.id, userId: null },
        ),
      ).toBe(true);
      expect(
        isEventVisibleToScope(
          legacyEvent,
          { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
          [],
          { tokenId: null, userId: "usr_local_owner" as never },
        ),
      ).toBe(false);
    } finally {
      subOwner.unsubscribe();
      subA.unsubscribe();
      subB.unsubscribe();
    }
  });

  test("4. Yjs AWARENESS auth, immediate eviction on doc space move, and zero post-revocation broadcast", async () => {
    const { baseUrl, instance } = await startNonBlockingWsServer();
    const adminSdk = createInkadeClient({ baseUrl });

    const doc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Yjs Awareness & Broadcast Security",
      contentMarkdown: "# Initial",
    });

    const { token: peerARecord, rawToken: peerAToken } = await adminSdk.tokens.create({
      name: "yjs-peer-a",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const { rawToken: peerBToken } = await adminSdk.tokens.create({
      name: "yjs-peer-b",
      scope: {
        permission: "write",
        spaceIds: "*",
        includeDescendants: true,
        denyHardDelete: true,
      },
    });

    const sdkA = createInkadeClient({ baseUrl, token: peerAToken });
    const sdkB = createInkadeClient({ baseUrl, token: peerBToken });

    // Connect Peer A and Peer B
    const [{ ticket: ticketA }, { ticket: ticketB }] = await Promise.all([
      sdkA.realtime.requestSyncTicket(doc.id),
      sdkB.realtime.requestSyncTicket(doc.id),
    ]);
    const wsA = new WebSocket(
      `${baseUrl.replace("http://", "ws://")}/api/v1/sync/${doc.id}?ticket=${encodeURIComponent(ticketA)}`,
    );
    const wsB = new WebSocket(
      `${baseUrl.replace("http://", "ws://")}/api/v1/sync/${doc.id}?ticket=${encodeURIComponent(ticketB)}`,
    );
    wsA.binaryType = "arraybuffer";
    wsB.binaryType = "arraybuffer";

    let aSynced = false;
    let bSynced = false;
    let aCloseCode: number | null = null;
    let recordA = false;
    let recordB = false;
    const framesA: number[] = [];
    const framesB: number[] = [];

    wsA.addEventListener("message", (evt) => {
      if (!(evt.data instanceof ArrayBuffer)) return;
      const decoded = decodeYjsFrame(new Uint8Array(evt.data));
      if (!decoded) return;
      if (recordA) framesA.push(decoded.msgType);
      if (decoded.msgType === YJS_MSG_SYNC_STEP_2) aSynced = true;
    });
    wsA.addEventListener("close", (evt) => {
      aCloseCode = evt.code;
    });

    wsB.addEventListener("message", (evt) => {
      if (!(evt.data instanceof ArrayBuffer)) return;
      const decoded = decodeYjsFrame(new Uint8Array(evt.data));
      if (!decoded) return;
      if (recordB) framesB.push(decoded.msgType);
      if (decoded.msgType === YJS_MSG_SYNC_STEP_2) bSynced = true;
    });

    await waitFor(() => aSynced && bSynced);

    // 4a. Revoke Peer A directly in DB (no TokenService event):
    // - Peer A sends AWARENESS -> must NOT broadcast to Peer B, and Peer A closes with 4001!
    await instance.repos.tokenRule.revokeApiToken(asWorkspaceId("ws_default"), peerARecord.id);
    recordB = true;
    recordA = true;

    const awarenessDoc = new Y.Doc();
    const awareness = new Awareness(awarenessDoc);
    awareness.setLocalState({ user: { name: "Revoked Attacker" } });
    const awarenessFrame = encodeYjsSyncMessage(
      YJS_MSG_AWARENESS,
      encodeAwarenessUpdate(awareness, [awarenessDoc.clientID]),
    );
    wsA.send(awarenessFrame);

    await waitFor(() => aCloseCode !== null);
    expect(aCloseCode as number | null).toBe(4001);
    await Bun.sleep(50);
    expect(framesB).not.toContain(YJS_MSG_AWARENESS);

    // 4b. New Peer C (read token) stays open while DB is mutated directly, then Peer B sends
    // UPDATE + AWARENESS -> Peer C receives ZERO frames and is evicted with 4001!
    const { token: peerCRecord, rawToken: peerCToken } = await adminSdk.tokens.create({
      name: "yjs-peer-c",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const sdkC = createInkadeClient({ baseUrl, token: peerCToken });
    const { ticket: ticketC } = await sdkC.realtime.requestSyncTicket(doc.id);
    const wsC = new WebSocket(
      `${baseUrl.replace("http://", "ws://")}/api/v1/sync/${doc.id}?ticket=${encodeURIComponent(ticketC)}`,
    );
    wsC.binaryType = "arraybuffer";
    let cSynced = false;
    let cCloseCode: number | null = null;
    let recordC = false;
    const framesC: number[] = [];

    wsC.addEventListener("message", (evt) => {
      if (!(evt.data instanceof ArrayBuffer)) return;
      const decoded = decodeYjsFrame(new Uint8Array(evt.data));
      if (!decoded) return;
      if (recordC) framesC.push(decoded.msgType);
      if (decoded.msgType === YJS_MSG_SYNC_STEP_2) cSynced = true;
    });
    wsC.addEventListener("close", (evt) => {
      cCloseCode = evt.code;
    });
    await waitFor(() => cSynced);

    // Narrow Peer C's scope directly in DB (bypassing TokenService)
    await instance.repos.tokenRule.updateApiToken(asWorkspaceId("ws_default"), peerCRecord.id, {
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.inbox],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    recordC = true;

    // Peer B sends an update and an awareness frame
    const bDoc = new Y.Doc();
    bDoc.getText("markdown").insert(0, "SECRET_AFTER_REVOKE");
    const enc = encoding.createEncoder();
    writeUpdate(enc, Y.encodeStateAsUpdate(bDoc));
    wsB.send(encoding.toUint8Array(enc));
    wsB.send(awarenessFrame);

    await waitFor(() => cCloseCode !== null);
    expect(cCloseCode as number | null).toBe(4001);
    await Bun.sleep(50);
    expect(framesC).toHaveLength(0);

    // 4c. Live session evicted immediately when document moves to an unauthorized space
    const { rawToken: peerDToken } = await adminSdk.tokens.create({
      name: "yjs-peer-d",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const sdkD = createInkadeClient({ baseUrl, token: peerDToken });
    const { ticket: ticketD } = await sdkD.realtime.requestSyncTicket(doc.id);
    const wsD = new WebSocket(
      `${baseUrl.replace("http://", "ws://")}/api/v1/sync/${doc.id}?ticket=${encodeURIComponent(ticketD)}`,
    );
    wsD.binaryType = "arraybuffer";
    let dSynced = false;
    let dCloseCode: number | null = null;
    wsD.addEventListener("message", (evt) => {
      if (!(evt.data instanceof ArrayBuffer)) return;
      const decoded = decodeYjsFrame(new Uint8Array(evt.data));
      if (decoded?.msgType === YJS_MSG_SYNC_STEP_2) dSynced = true;
    });
    wsD.addEventListener("close", (evt) => {
      dCloseCode = evt.code;
    });
    await waitFor(() => dSynced);

    // Move document out of research space -> Peer D must close immediately via SSE->Yjs hook
    await adminSdk.documents.update(doc.id, { spaceId: asSpaceId(DEFAULT_SPACE_IDS.inbox) });
    await waitFor(() => dCloseCode !== null);
    expect(dCloseCode as number | null).toBe(4001);

    // 4d. A write peer whose scope narrowed out of read+write sending UPDATE is evicted with 4001
    const doc2 = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Yjs Write Eviction",
      contentMarkdown: "# Start",
    });
    const { token: peerERecord, rawToken: peerEToken } = await adminSdk.tokens.create({
      name: "yjs-peer-e",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const sdkE = createInkadeClient({ baseUrl, token: peerEToken });
    const { ticket: ticketE } = await sdkE.realtime.requestSyncTicket(doc2.id);
    const wsE = new WebSocket(
      `${baseUrl.replace("http://", "ws://")}/api/v1/sync/${doc2.id}?ticket=${encodeURIComponent(ticketE)}`,
    );
    wsE.binaryType = "arraybuffer";
    let eSynced = false;
    let eCloseCode: number | null = null;
    wsE.addEventListener("message", (evt) => {
      if (!(evt.data instanceof ArrayBuffer)) return;
      const decoded = decodeYjsFrame(new Uint8Array(evt.data));
      if (decoded?.msgType === YJS_MSG_SYNC_STEP_2) eSynced = true;
    });
    wsE.addEventListener("close", (evt) => {
      eCloseCode = evt.code;
    });
    await waitFor(() => eSynced);

    // Narrow Peer E directly in DB so it loses read+write access, then Peer E sends UPDATE
    await instance.repos.tokenRule.updateApiToken(asWorkspaceId("ws_default"), peerERecord.id, {
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.inbox],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const eDoc = new Y.Doc();
    eDoc.getText("markdown").insert(0, "UNAUTHORIZED_WRITE");
    const encE = encoding.createEncoder();
    writeUpdate(encE, Y.encodeStateAsUpdate(eDoc));
    wsE.send(encoding.toUint8Array(encE));

    await waitFor(() => eCloseCode !== null);
    expect(eCloseCode as number | null).toBe(4001);
    const persistedDoc2 = await adminSdk.documents.get(doc2.id);
    expect(persistedDoc2.contentMarkdown).toBe("# Start");
    eDoc.destroy();

    wsB.close();
    awareness.destroy();
    awarenessDoc.destroy();
    bDoc.destroy();
  });

  test("5a. Pinned-IP SSRF fetch blocks DNS-rebinding TOCTOU and redirect hops", async () => {
    // 1. Live socket pinning: pinnedNodeFetch connects to pinned IP while preserving Host header
    let observedHost = "";
    let observedPath = "";
    const srv = http.createServer((req, res) => {
      observedHost = req.headers.host ?? "";
      observedPath = req.url ?? "";
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("pinned-ok");
    });
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
    try {
      const addr = srv.address() as { port: number };
      const res = await pinnedNodeFetch(
        new URL(`http://rebind-victim.example:${addr.port}/rss.xml?v=1`),
        ["127.0.0.1"],
      );
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("pinned-ok");
      expect(observedHost).toBe(`rebind-victim.example:${addr.port}`);
      expect(observedPath).toBe("/rss.xml?v=1");
    } finally {
      srv.close();
    }

    // 2. safeFetchExternal calls resolveDns ONCE per hop (eliminating TOCTOU) and re-pins redirects
    let dnsCalls = 0;
    const result = await safeFetchExternal("https://public-rebind.example/start", {
      resolveDns: () => {
        dnsCalls += 1;
        if (dnsCalls === 1) return Promise.resolve(["93.184.216.34"]);
        // If anything re-queried DNS on the same hop, it would get loopback!
        return Promise.resolve(["127.0.0.1"]);
      },
      fetchFn: () => Promise.resolve(new Response("ok", { status: 200 })),
    });
    expect(dnsCalls).toBe(1);
    expect(await result.response.text()).toBe("ok");

    // 3. Redirect hop re-resolves and blocks when hop 2 resolves to private IP
    let redirectDnsCalls = 0;
    let hopErr: unknown = null;
    try {
      await safeFetchExternal("https://hop1.example/feed", {
        resolveDns: (host) => {
          redirectDnsCalls += 1;
          if (host === "hop1.example") return Promise.resolve(["93.184.216.34"]);
          return Promise.resolve(["169.254.169.254"]);
        },
        fetchFn: () =>
          Promise.resolve(
            new Response(null, {
              status: 302,
              headers: { location: "http://hop2.example/metadata" },
            }),
          ),
      });
    } catch (err) {
      hopErr = err;
    }
    expect(redirectDnsCalls).toBe(2);
    expect(hopErr).toBeInstanceOf(InkadeError);
    expect((hopErr as InkadeError).code).toBe("FORBIDDEN");

    // 4. createPinnedFetchForTransport blocks DNS rebinding & redirects on live AI transport
    const liveTransport = createSafeFetchTransport({
      resolveDns: () => Promise.resolve(["127.0.0.1"]),
    });
    const pinnedAiFetch = createPinnedFetchForTransport(liveTransport);
    let aiFetchErr: unknown = null;
    try {
      await pinnedAiFetch("https://rebind-ai.example/v1/chat/completions");
    } catch (err) {
      aiFetchErr = err;
    }
    expect(aiFetchErr).toBeInstanceOf(InkadeError);
    expect((aiFetchErr as InkadeError).code).toBe("FORBIDDEN");
  });

  test("5b. IngestService.updateFeed enforces URL SSRF validation and syncAllEnabledFeeds isolates failures", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-pr06-rss-" });
    const adminSdk = createInkadeClient({ baseUrl });

    const adminPrincipal: Principal = {
      kind: "user",
      userId: "usr_local_owner" as never,
      workspaceId: asWorkspaceId("ws_default"),
      scope: {
        permission: "admin",
        spaceIds: "*",
        includeDescendants: true,
        denyHardDelete: false,
      },
      actorType: "human",
      actorId: "usr_local_owner" as never,
    };

    // Mock safe DNS and multi-feed responses
    instance.services.ingest.setTestTransport({
      resolveDns: (host) => {
        if (host.includes("private")) return Promise.resolve(["127.0.0.1"]);
        return Promise.resolve(["93.184.216.34"]);
      },
      fetchFn: (input) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("unreachable.example")) {
          return Promise.resolve(new Response("Upstream error", { status: 503 }));
        }
        if (url.includes("malformed.example")) {
          return Promise.resolve(
            new Response("<not-a-valid-rss-xml><<<", {
              status: 200,
              headers: { "content-type": "application/xml" },
            }),
          );
        }
        return Promise.resolve(
          new Response(
            `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>Valid Feed</title>
<item><title>Valid Article 1</title><link>https://valid.example/p1</link><description>Hello 1</description></item>
<item><title>Valid Article 2</title><link>https://valid.example/p2</link><description>Hello 2</description></item>
</channel></rss>`,
            { status: 200, headers: { "content-type": "application/rss+xml" } },
          ),
        );
      },
    });

    const unreachableFeed = await adminSdk.rssFeeds.create({
      url: "https://unreachable.example/feed.xml",
      targetSpaceId: asSpaceId(DEFAULT_SPACE_IDS.inbox),
    });
    const malformedFeed = await adminSdk.rssFeeds.create({
      url: "https://malformed.example/feed.xml",
      targetSpaceId: asSpaceId(DEFAULT_SPACE_IDS.inbox),
    });
    const validFeed = await adminSdk.rssFeeds.create({
      url: "https://valid.example/feed.xml",
      targetSpaceId: asSpaceId(DEFAULT_SPACE_IDS.inbox),
    });

    // updateFeed must reject unsafe URLs (both literal private IPs and private DNS)
    for (const badUrl of [
      "http://127.0.0.1:8080/internal",
      "http://169.254.169.254/latest/meta-data",
      "https://private-rebind.example/feed.xml",
      "file:///etc/passwd",
    ]) {
      let updateErr: unknown = null;
      try {
        await instance.services.ingest.updateFeed(adminPrincipal, validFeed.id, {
          url: badUrl,
        } as never);
      } catch (err) {
        updateErr = err;
      }
      expect(updateErr).toBeInstanceOf(InkadeError);
      expect((updateErr as InkadeError).code).toBe("FORBIDDEN");
    }

    // syncAllEnabledFeeds must isolate per-feed errors and still sync validFeed
    const results = await adminSdk.rssFeeds.syncAll();
    expect(results).toHaveLength(3);

    const rUnreachable = results.find((r) => r.feed.id === unreachableFeed.id);
    const rMalformed = results.find((r) => r.feed.id === malformedFeed.id);
    const rValid = results.find((r) => r.feed.id === validFeed.id);

    expect(rUnreachable).toBeDefined();
    expect(rUnreachable!.createdCount).toBe(0);
    expect(rUnreachable!.feed.lastError).toContain("HTTP 503");
    expect(rUnreachable!.feed.lastFetchedAt).not.toBeNull();

    expect(rMalformed).toBeDefined();
    expect(rMalformed!.createdCount).toBe(0);
    expect(rMalformed!.feed.lastError).toBeTruthy();
    expect(rMalformed!.feed.lastFetchedAt).not.toBeNull();

    expect(rValid).toBeDefined();
    expect(rValid!.createdCount).toBe(2);
    expect(rValid!.feed.lastError).toBeNull();

    // Verify ClipperService also uses safeFetchExternal with single DNS resolution & redirect blocking
    let clipDnsCalls = 0;
    const clipHarness = await startTestServer({
      prefix: "inkade-pr06-clip-",
      clipperResolveDns: (host) => {
        clipDnsCalls += 1;
        if (host === "clip-hop2.internal" || host === "clip-rebind2.example") {
          return Promise.resolve(["127.0.0.1"]);
        }
        return Promise.resolve(["93.184.216.34"]);
      },
      clipperFetch: () =>
        Promise.resolve(
          new Response(null, {
            status: 302,
            headers: { location: "http://clip-rebind2.example/secret" },
          }),
        ),
    });
    const clipSdk = createInkadeClient({ baseUrl: clipHarness.baseUrl });
    await expectApiError(
      clipSdk.clips.ingestUrl({ url: "https://clip-hop1.example/article" }),
      403,
      "FORBIDDEN",
    );
    expect(clipDnsCalls).toBe(2);
  });
});
