import { describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  asDocumentId,
  asSpaceId,
  createClientDeterministicId,
  ID_PREFIXES,
  sha256Hex,
  SYNC_WIRE_PROTOCOL_VERSION,
  type SyncMutationEnvelope,
  type SyncMutationOp,
  type SyncPushRequest,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeApp } from "../../app.ts";
import type { BlobObjectStore } from "../blob/object-store.ts";
import {
  createTestApp,
  makeOwnerPrincipal,
  makeScopedPrincipal,
  registerAutoCleanup,
} from "../../test/harness.ts";
import { SyncPushService } from "./sync-push-service.ts";
import { createSyncGroupPrepareContext } from "./sync-push-inline-refs.ts";
import {
  assertDailyRedirectTagsAllowed,
  preflightStagedDocumentOp,
  recordPendingDocumentLifecycleState,
  recordPendingDocumentPatchState,
  recordPendingDocumentUpsertState,
} from "./sync-push-staged-auth.ts";
import type { SyncBlobReader } from "./types.ts";

registerAutoCleanup();

const STRONG_SECRET = "a4a2-strong-random-secret-0123456789abcdef";

function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "inkade-a4a2-"));
  return fn(dir).finally(() => {
    rmSync(dir, { recursive: true, force: true });
  });
}

let seqCounter = 1;
function makeEnvelope(
  clientId: string,
  partitionKey: string,
  op: SyncMutationOp,
  options: { readonly groupId?: string | undefined; readonly mutationId?: string | undefined } = {},
): SyncMutationEnvelope {
  return {
    mutationId: options.mutationId ?? `mut_${createClientDeterministicId(ID_PREFIXES.event).slice(4)}`,
    clientId,
    clientSeq: seqCounter++,
    partitionKey,
    createdAt: new Date().toISOString(),
    op,
    ...(options.groupId !== undefined ? { groupId: options.groupId } : {}),
  };
}

function makeRequest(clientId: string, mutations: readonly SyncMutationEnvelope[]): SyncPushRequest {
  return { clientId, protocolVersion: SYNC_WIRE_PROTOCOL_VERSION, mutations };
}

async function setupPush(bodies: ReadonlyMap<string, string>) {
  const harness = await createTestApp({ prefix: "inkade-a4a2-push-", inMemory: true });
  const { kernel, services, sseHub } = harness.instance;
  const reads: string[] = [];
  const releases: string[] = [];
  const blobReader: SyncBlobReader = {
    readAssembledUtf8: (key) => {
      reads.push(key.sha256);
      const markdown = bodies.get(key.sha256);
      if (markdown === undefined) return Promise.resolve(null);
      return Promise.resolve({
        markdown,
        receipt: { key, generation: "00000000-0000-4000-8000-000000000001" },
      });
    },
    releaseAssembledBlob: (receipt) => {
      releases.push(receipt.key.sha256);
      return Promise.resolve(true);
    },
  };
  const service = new SyncPushService({
    kernel,
    sseHub,
    documentService: services.document,
    outlineService: services.outline,
    commandPipeline: services.commandPipeline,
    blobReader,
  });
  return { instance: harness.instance, kernel, services, service, reads, releases };
}

describe("A4a.2 legacy sync-blobs startup drain gate", () => {
  test("blocks startup on non-empty legacy sync-blobs and leaves files untouched through shutdown", async () => {
    await withTempDir(async (dir) => {
      const dataDir = join(dir, "data");
      const dbPath = join(dir, "inkade.db");
      const legacyFile = join(dataDir, "sync-blobs", "ws_default", "a".repeat(64), "meta.json");
      mkdirSync(join(dataDir, "sync-blobs", "ws_default", "a".repeat(64)), { recursive: true });
      writeFileSync(legacyFile, '{"legacy":true}');

      const app = createInkadeApp({
        dbPath,
        dataDir,
        localAutoAuth: true,
        authSecret: STRONG_SECRET,
        enableBriefingScheduler: false,
        enableCalendarRefreshScheduler: false,
      });
      try {
        const startupError = await app.ready.then(
          () => null,
          (err: unknown) => err,
        );
        expect(startupError).toBeInstanceOf(Error);
        expect((startupError as Error).message).toMatch(/Legacy sync staging/i);
        const health = await app.app.request("http://localhost/api/v1/health");
        expect(health.status).toBe(503);
        await health.arrayBuffer();
      } finally {
        await app.shutdown({ graceMs: 500 });
      }
      expect(existsSync(legacyFile)).toBe(true);
      expect(await readFile(legacyFile, "utf8")).toBe('{"legacy":true}');
    });
  });

  test("blocks startup on legacy symlink and allows empty nested legacy dirs", async () => {
    await withTempDir(async (dir) => {
      const emptyData = join(dir, "empty-data");
      mkdirSync(join(emptyData, "sync-blobs", "ws_default", "b".repeat(64)), { recursive: true });
      const okApp = createInkadeApp({
        dbPath: join(dir, "ok.db"),
        dataDir: emptyData,
        localAutoAuth: true,
        authSecret: STRONG_SECRET,
        enableBriefingScheduler: false,
        enableCalendarRefreshScheduler: false,
      });
      try {
        await okApp.ready;
        const health = await okApp.app.request("http://localhost/api/v1/health");
        expect(health.status).toBe(200);
        await health.arrayBuffer();
      } finally {
        await okApp.shutdown({ graceMs: 500 });
      }

      const symlinkData = join(dir, "symlink-data");
      const target = join(dir, "outside");
      mkdirSync(join(symlinkData, "sync-blobs"), { recursive: true });
      writeFileSync(target, "outside-secret");
      symlinkSync(target, join(symlinkData, "sync-blobs", "ws_default"));
      const badApp = createInkadeApp({
        dbPath: join(dir, "bad.db"),
        dataDir: symlinkData,
        localAutoAuth: true,
        authSecret: STRONG_SECRET,
        enableBriefingScheduler: false,
        enableCalendarRefreshScheduler: false,
      });
      try {
        const startupError = await badApp.ready.then(
          () => null,
          (err: unknown) => err,
        );
        expect(startupError).toBeInstanceOf(Error);
        expect((startupError as Error).message).toMatch(/Legacy sync staging/i);
      } finally {
        await badApp.shutdown({ graceMs: 500 });
      }
      expect(await readFile(target, "utf8")).toBe("outside-secret");
    });
  });
});

describe("A4a.2 preflight authorization before staged reads", () => {
  test("a replayed restore cannot authorize reading a staged patch after re-trash", async () => {
    const body = "Do not read me";
    const hash = sha256Hex(body);
    const { kernel, services, service, reads, releases } = await setupPush(new Map([[hash, body]]));
    const owner = makeOwnerPrincipal();
    const doc = await services.document.createDocument(owner, {
      kind: "article", spaceId: DEFAULT_SPACE_IDS.research, title: "Replay", contentMarkdown: "Original",
    });
    await services.document.trashDocument(owner, doc.id);
    const client = "cli_replayed_restore";
    const groupId = "grp_replayed_restore";
    const partition = `doc:${doc.id}`;
    const restore = makeEnvelope(client, partition, {
      op: "object.lifecycle", entityType: "document", entityId: doc.id, transition: "restore",
    }, { groupId });
    const first = await service.push(owner, makeRequest(client, [restore]));
    expect(first.results[0]?.status).toBe("applied");
    expect((await kernel.proseTree.getDocumentById(owner.workspaceId, doc.id))?.trashedAt).toBeNull();
    await services.document.trashDocument(owner, doc.id);
    const before = await kernel.proseTree.getDocumentById(owner.workspaceId, doc.id);
    expect(before?.trashGeneration).toBeDefined();
    const second = await service.push(owner, makeRequest(client, [
      restore,
      makeEnvelope(client, partition, {
        op: "prose.patch", documentId: doc.id, baseVersion: doc.version,
        baseContentSha256: sha256Hex("Original"), contentSha256: hash,
        contentBlobSha256: hash, referencedAttachmentIds: [],
      }, { groupId }),
    ]));
    expect(second.results[1]).toMatchObject({ status: "rejected", errorCode: "CONFLICT" });
    expect(reads).toEqual([]);
    expect(releases).toEqual([]);
    expect(await kernel.proseTree.getDocumentById(owner.workspaceId, doc.id)).toEqual(before);
  });

  test("staging preserves inline-only permitted tags on creation without granting unrelated tags", async () => {
    const writer = makeScopedPrincipal({
      permission: "write", spaceIds: [DEFAULT_SPACE_IDS.research], tagAllowlist: ["work"],
    }, { tokenId: "tok_inline_allowed" });
    const ok = "Body carries inline #work tag";
    const denied = "Body carries inline #secret tag";
    const { service, kernel, releases } = await setupPush(new Map([[sha256Hex(ok), ok], [sha256Hex(denied), denied]]));
    const client = "cli_inline_allowed";
    for (const body of [ok, denied]) {
      const id = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
      const res = await service.push(writer, makeRequest(client, [makeEnvelope(client, `doc:${id}`, {
        op: "object.upsert", entityType: "document", entityId: id,
        payload: {
          kind: "article", title: "Inline tag", spaceId: DEFAULT_SPACE_IDS.research,
          pinned: false, tags: [], contentBlobSha256: sha256Hex(body),
        },
      })]));
      const saved = await kernel.proseTree.getDocumentById(writer.workspaceId, id);
      if (body === ok) {
        expect(res.results[0]?.status).toBe("applied");
        expect(saved?.contentMarkdown).toBe(ok);
        expect(saved?.tags).toContain("work");
      } else {
        expect(res.results[0]).toMatchObject({ status: "rejected", errorCode: "FORBIDDEN" });
        expect(saved).toBeNull();
      }
    }
    expect(releases).toEqual([sha256Hex(ok)]);
  });

  test("Sync V3 accepts mixed-case SHA references and consumes one normalized receipt", async () => {
    const body = "Mixed case content digest";
    const hash = sha256Hex(body);
    const { service, reads, releases } = await setupPush(new Map([[hash, body]]));
    const client = "cli_mixed_sha";
    const id = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const result = await service.push(makeOwnerPrincipal(), makeRequest(client, [makeEnvelope(client, `doc:${id}`, {
      op: "object.upsert", entityType: "document", entityId: id,
      payload: {
        spaceId: DEFAULT_SPACE_IDS.research, kind: "article", title: "Mixed case", tags: [],
        pinned: false, contentBlobSha256: hash.toUpperCase(),
      },
    })]));
    expect(result.results[0]?.status).toBe("applied");
    expect(reads).toEqual([hash]);
    expect(releases).toEqual([hash]);
  });

  test("never reads staged blobs for denied create, same-ID collision/ignore, read-only, trashed, or denied daily redirect", async () => {
    const body = "# Secret staged content";
    const bodyHash = sha256Hex(body);
    const { services, service, reads, releases } = await setupPush(new Map([[bodyHash, body]]));
    const owner = makeOwnerPrincipal();
    const researchDoc = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Research Doc",
      contentMarkdown: "# initial",
      tags: ["public"],
    });
    const trashedDoc = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "Trashed Inbox Doc",
      contentMarkdown: "# trashed",
      tags: ["public"],
    });
    await services.document.trashDocument(owner, trashedDoc.id);

    const dailyDate = "2099-05-01";
    await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: `Daily ${dailyDate}`,
      dailyDate,
      contentMarkdown: "# canonical daily",
      tags: ["public"],
    });

    const reader = makeScopedPrincipal(
      { permission: "read", spaceIds: [DEFAULT_SPACE_IDS.research] },
      { tokenId: "tok_preflight_ro" },
    );
    const inboxWriter = makeScopedPrincipal(
      {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.inbox, DEFAULT_SPACE_IDS.daily],
        tagAllowlist: ["public"],
        allowedTrustTiers: ["owner_authored", "agent_authored"],
      },
      { tokenId: "tok_preflight_inbox" },
    );

    const resReadOnly = await service.push(
      reader,
      makeRequest("cli_ro", [
        makeEnvelope("cli_ro", `doc:${researchDoc.id}`, {
          op: "prose.patch",
          documentId: researchDoc.id,
          baseVersion: researchDoc.version,
          baseContentSha256: sha256Hex("# initial"),
          contentSha256: bodyHash,
          contentBlobSha256: bodyHash,
          referencedAttachmentIds: [],
        }),
      ]),
    );
    expect(resReadOnly.results[0]?.errorCode).toBe("FORBIDDEN");

    const resTrashed = await service.push(
      inboxWriter,
      makeRequest("cli_trashed", [
        makeEnvelope("cli_trashed", `doc:${trashedDoc.id}`, {
          op: "prose.patch",
          documentId: trashedDoc.id,
          baseVersion: trashedDoc.version,
          baseContentSha256: sha256Hex("# trashed"),
          contentSha256: bodyHash,
          contentBlobSha256: bodyHash,
          referencedAttachmentIds: [],
        }),
      ]),
    );
    expect(resTrashed.results[0]?.errorCode).toBe("CONFLICT");

    const hiddenCreateId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const resHiddenCreate = await service.push(
      inboxWriter,
      makeRequest("cli_hidden_create", [
        makeEnvelope("cli_hidden_create", `doc:${hiddenCreateId}`, {
          op: "object.upsert",
          entityType: "document",
          entityId: hiddenCreateId,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.research,
            kind: "article",
            title: "Hidden Create",
            contentBlobSha256: bodyHash,
            tags: ["public"],
            pinned: false,
          },
        }),
      ]),
    );
    expect(resHiddenCreate.results[0]?.errorCode).toBe("NOT_FOUND");

    const tagCreateId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const resTagCreate = await service.push(
      inboxWriter,
      makeRequest("cli_tag_create", [
        makeEnvelope("cli_tag_create", `doc:${tagCreateId}`, {
          op: "object.upsert",
          entityType: "document",
          entityId: tagCreateId,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.inbox,
            kind: "article",
            title: "Disallowed Tag",
            contentBlobSha256: bodyHash,
            tags: ["secret"],
            pinned: false,
          },
        }),
      ]),
    );
    expect(resTagCreate.results[0]?.errorCode).toBe("FORBIDDEN");

    const trustCreateId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const resTrustCreate = await service.push(
      inboxWriter,
      makeRequest("cli_trust_create", [
        makeEnvelope("cli_trust_create", `doc:${trustCreateId}`, {
          op: "object.upsert",
          entityType: "document",
          entityId: trustCreateId,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.inbox,
            kind: "clip",
            title: "Disallowed Trust",
            contentBlobSha256: bodyHash,
            tags: ["public"],
            pinned: false,
          },
        }),
      ]),
    );
    expect(resTrustCreate.results[0]?.errorCode).toBe("FORBIDDEN");

    const resCollision = await service.push(
      inboxWriter,
      makeRequest("cli_collision", [
        makeEnvelope("cli_collision", `doc:${researchDoc.id}`, {
          op: "object.upsert",
          entityType: "document",
          entityId: researchDoc.id,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.inbox,
            kind: "article",
            title: "Collide",
            contentBlobSha256: bodyHash,
            tags: ["public"],
            pinned: false,
          },
        }),
      ]),
    );
    expect(resCollision.results[0]?.errorCode).toBe("CONFLICT");

    const resDailyDenied = await service.push(
      inboxWriter,
      makeRequest("cli_daily_denied", [
        makeEnvelope("cli_daily_denied", `daily:${dailyDate}`, {
          op: "object.upsert",
          entityType: "document",
          entityId: asDocumentId(createClientDeterministicId(ID_PREFIXES.document)),
          payload: {
            spaceId: DEFAULT_SPACE_IDS.daily,
            kind: "article",
            title: `Daily ${dailyDate}`,
            dailyDate,
            contentBlobSha256: bodyHash,
            tags: ["public"],
            pinned: false,
          },
        }),
      ]),
    );
    expect(resDailyDenied.results[0]?.errorCode).toBe("NOT_FOUND");

    const ownDoc = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "Own Inbox Doc",
      contentMarkdown: "# mine",
      tags: ["public"],
    });
    const resIgnored = await service.push(
      inboxWriter,
      makeRequest("cli_ignored", [
        makeEnvelope("cli_ignored", `doc:${ownDoc.id}`, {
          op: "object.upsert",
          entityType: "document",
          entityId: ownDoc.id,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.inbox,
            kind: "article",
            title: "Ignored Same ID",
            contentBlobSha256: bodyHash,
            tags: ["public"],
            pinned: false,
          },
        }),
      ]),
    );
    expect(resIgnored.results[0]?.status).toBe("applied");

    expect(reads).toEqual([]);
    expect(releases).toEqual([]);
  });

  test("sequential group tracks pending doc metadata/lifecycle so later denied staged patch does zero reads and rolls back", async () => {
    const body = "# Patched body";
    const bodyHash = sha256Hex(body);
    const { kernel, service, reads, releases } = await setupPush(new Map([[bodyHash, body]]));
    const writer = makeScopedPrincipal(
      {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.inbox],
        tagAllowlist: ["public"],
        allowedTrustTiers: ["owner_authored", "agent_authored"],
      },
      { tokenId: "tok_grp_meta" },
    );

    const docId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const groupRes = await service.push(
      writer,
      makeRequest("cli_grp_meta", [
        makeEnvelope(
          "cli_grp_meta",
          `doc:${docId}`,
          {
            op: "object.upsert",
            entityType: "document",
            entityId: docId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.inbox,
              kind: "article",
              title: "Group Create",
              contentMarkdown: "# base",
              tags: ["public"],
              pinned: false,
            },
          },
          { groupId: "grp_meta_1" },
        ),
        makeEnvelope(
          "cli_grp_meta",
          `doc:${docId}`,
          {
            op: "object.patch",
            entityType: "document",
            entityId: docId,
            patch: { addTags: ["secret"] },
          },
          { groupId: "grp_meta_1" },
        ),
        makeEnvelope(
          "cli_grp_meta",
          `doc:${docId}`,
          {
            op: "prose.patch",
            documentId: docId,
            baseVersion: 1,
            baseContentSha256: sha256Hex("# base"),
            contentSha256: bodyHash,
            contentBlobSha256: bodyHash,
            referencedAttachmentIds: [],
          },
          { groupId: "grp_meta_1" },
        ),
      ]),
    );
    expect(groupRes.results.every((r) => r.status === "rejected")).toBe(true);
    expect(await kernel.proseTree.getDocumentById(writer.workspaceId, docId)).toBeNull();

    const trashedDocId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const trashGroupRes = await service.push(
      writer,
      makeRequest("cli_grp_trash", [
        makeEnvelope(
          "cli_grp_trash",
          `doc:${trashedDocId}`,
          {
            op: "object.upsert",
            entityType: "document",
            entityId: trashedDocId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.inbox,
              kind: "article",
              title: "Group Trash",
              contentMarkdown: "# base",
              tags: ["public"],
              pinned: false,
            },
          },
          { groupId: "grp_trash_1" },
        ),
        makeEnvelope(
          "cli_grp_trash",
          `doc:${trashedDocId}`,
          {
            op: "object.lifecycle",
            entityType: "document",
            entityId: trashedDocId,
            transition: "trash",
          },
          { groupId: "grp_trash_1" },
        ),
        makeEnvelope(
          "cli_grp_trash",
          `doc:${trashedDocId}`,
          {
            op: "prose.patch",
            documentId: trashedDocId,
            baseVersion: 2,
            baseContentSha256: sha256Hex("# base"),
            contentSha256: bodyHash,
            contentBlobSha256: bodyHash,
            referencedAttachmentIds: [],
          },
          { groupId: "grp_trash_1" },
        ),
      ]),
    );
    expect(trashGroupRes.results.every((r) => r.status === "rejected")).toBe(true);
    expect(await kernel.proseTree.getDocumentById(writer.workspaceId, trashedDocId)).toBeNull();
    expect(reads).toEqual([]);
    expect(releases).toEqual([]);
  });

  test("covers authorized daily redirect->alias->patch, body-only inline tag denial, restore/hard_delete tracking, ABA commit change, replay-first, and partial batch commit", async () => {
    const bodyPublic = "# Public body\n\nSafe text.";
    const bodyPublicHash = sha256Hex(bodyPublic);
    const bodySecretTag = "# Secret body #secret";
    const bodySecretTagHash = sha256Hex(bodySecretTag);
    const dailyInitial = "# Daily initial";
    const dailyDate = "2099-08-15";

    const bodies = new Map([
      [bodyPublicHash, bodyPublic],
      [bodySecretTagHash, bodySecretTag],
    ]);
    const harness = await createTestApp({ prefix: "inkade-a4a2-full-", inMemory: true });
    const { kernel, services, sseHub } = harness.instance;
    const owner = makeOwnerPrincipal();
    const reads: string[] = [];
    const releases: string[] = [];
    let onReadHook: ((sha: string) => Promise<void>) | undefined;
    const blobReader: SyncBlobReader = {
      readAssembledUtf8: async (key) => {
        reads.push(key.sha256);
        await onReadHook?.(key.sha256);
        const markdown = bodies.get(key.sha256);
        if (markdown === undefined) return null;
        return {
          markdown,
          receipt: { key, generation: "00000000-0000-4000-8000-000000000002" },
        };
      },
      releaseAssembledBlob: (receipt) => {
        releases.push(receipt.key.sha256);
        return Promise.resolve(true);
      },
    };
    const service = new SyncPushService({
      kernel,
      sseHub,
      documentService: services.document,
      outlineService: services.outline,
      commandPipeline: services.commandPipeline,
      blobReader,
    });

    const writer = makeScopedPrincipal(
      {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.inbox, DEFAULT_SPACE_IDS.daily],
        tagAllowlist: ["public"],
        allowedTrustTiers: ["owner_authored", "agent_authored"],
      },
      { tokenId: "tok_full_writer" },
    );

    // 1. Authorized daily doc + redirect -> alias -> patch with allowed tag update
    const canonicalDaily = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.daily,
      kind: "article",
      title: `Daily ${dailyDate}`,
      dailyDate,
      contentMarkdown: dailyInitial,
      tags: ["public"],
    });
    const localDailyAlias = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const redirectRes = await service.push(
      writer,
      makeRequest("cli_daily_ok", [
        makeEnvelope(
          "cli_daily_ok",
          `daily:${dailyDate}`,
          {
            op: "object.upsert",
            entityType: "document",
            entityId: localDailyAlias,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.daily,
              kind: "article",
              title: `Daily ${dailyDate}`,
              dailyDate,
              contentMarkdown: "# Redirected",
              tags: ["public"],
              pinned: false,
            },
          },
          { groupId: "grp_daily_ok" },
        ),
        makeEnvelope(
          "cli_daily_ok",
          `daily:${dailyDate}`,
          {
            op: "prose.patch",
            documentId: localDailyAlias,
            baseVersion: canonicalDaily.version,
            baseContentSha256: sha256Hex(dailyInitial),
            contentSha256: bodyPublicHash,
            contentBlobSha256: bodyPublicHash,
            referencedAttachmentIds: [],
          },
          { groupId: "grp_daily_ok" },
        ),
      ]),
    );
    expect(redirectRes.results.map((r) => r.status)).toEqual(["redirected", "applied"]);
    expect((await kernel.proseTree.getDocumentById(owner.workspaceId, canonicalDaily.id))?.contentMarkdown).toBe(bodyPublic);
    expect(releases).toEqual([bodyPublicHash]);

    // 2. Body-dependent inline #secret tag: allowed after explicit-tag preflight, denied at commit, zero release.
    reads.length = 0;
    releases.length = 0;
    const inlineSecretId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const inlineSecretRes = await service.push(
      writer,
      makeRequest("cli_inline_secret", [
        makeEnvelope("cli_inline_secret", `doc:${inlineSecretId}`, {
          op: "object.upsert",
          entityType: "document",
          entityId: inlineSecretId,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.inbox,
            kind: "article",
            title: "Explicit public inline secret",
            contentBlobSha256: bodySecretTagHash,
            tags: ["public"],
            pinned: false,
          },
        }),
      ]),
    );
    expect(inlineSecretRes.results[0]?.errorCode).toBe("FORBIDDEN");
    expect(reads).toEqual([bodySecretTagHash]);
    expect(releases).toEqual([]);
    expect(await kernel.proseTree.getDocumentById(owner.workspaceId, inlineSecretId)).toBeNull();

    // 3. Sequential group: create -> trash -> restore -> patch succeeds; create -> hard_delete -> patch reads 0.
    reads.length = 0;
    releases.length = 0;
    const restoreDocId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const restoreRes = await service.push(
      writer,
      makeRequest("cli_restore_group", [
        makeEnvelope(
          "cli_restore_group",
          `doc:${restoreDocId}`,
          {
            op: "object.upsert",
            entityType: "document",
            entityId: restoreDocId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.inbox,
              kind: "article",
              title: "Restore Group",
              contentMarkdown: "# v1",
              tags: ["public"],
              pinned: false,
            },
          },
          { groupId: "grp_restore_ok" },
        ),
        makeEnvelope(
          "cli_restore_group",
          `doc:${restoreDocId}`,
          { op: "object.lifecycle", entityType: "document", entityId: restoreDocId, transition: "trash" },
          { groupId: "grp_restore_ok" },
        ),
        makeEnvelope(
          "cli_restore_group",
          `doc:${restoreDocId}`,
          { op: "object.lifecycle", entityType: "document", entityId: restoreDocId, transition: "restore" },
          { groupId: "grp_restore_ok" },
        ),
        makeEnvelope(
          "cli_restore_group",
          `doc:${restoreDocId}`,
          {
            op: "prose.patch",
            documentId: restoreDocId,
            baseVersion: 1,
            baseContentSha256: sha256Hex("# v1"),
            contentSha256: bodyPublicHash,
            contentBlobSha256: bodyPublicHash,
            referencedAttachmentIds: [],
          },
          { groupId: "grp_restore_ok" },
        ),
      ]),
    );
    expect(restoreRes.results.every((r) => r.status === "applied")).toBe(true);
    expect(reads).toEqual([bodyPublicHash]);
    expect(releases).toEqual([bodyPublicHash]);

    // Admin hard_delete inside group suppresses staged read on subsequent patch.
    reads.length = 0;
    releases.length = 0;
    const doomed = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "Doomed",
      contentMarkdown: "# bye",
      tags: ["public"],
    });
    const trashedDoomed = await services.document.trashDocument(owner, doomed.id);
    const delGroupRes = await service.push(
      owner,
      makeRequest("cli_del_group", [
        makeEnvelope(
          "cli_del_group",
          `doc:${doomed.id}`,
          {
            op: "object.lifecycle",
            entityType: "document",
            entityId: doomed.id,
            transition: "hard_delete",
            transitionParams: { expectedTrashGeneration: trashedDoomed.trashGeneration! },
          },
          { groupId: "grp_hard_del" },
        ),
        makeEnvelope(
          "cli_del_group",
          `doc:${doomed.id}`,
          {
            op: "prose.patch",
            documentId: doomed.id,
            baseVersion: trashedDoomed.version,
            baseContentSha256: sha256Hex("# bye"),
            contentSha256: bodyPublicHash,
            contentBlobSha256: bodyPublicHash,
            referencedAttachmentIds: [],
          },
          { groupId: "grp_hard_del" },
        ),
      ]),
    );
    expect(delGroupRes.results.every((r) => r.status === "rejected")).toBe(true);
    expect(reads).toEqual([]);
    expect(releases).toEqual([]);
    expect(await kernel.proseTree.getDocumentById(owner.workspaceId, doomed.id)).not.toBeNull();

    // 4. ABA authority change between prepare read and commit: doc moved to hidden space -> rejected, no release.
    reads.length = 0;
    releases.length = 0;
    const abaDoc = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "ABA Target",
      contentMarkdown: "# before",
      tags: ["public"],
    });
    onReadHook = async () => {
      onReadHook = undefined;
      await services.document.updateDocument(owner, abaDoc.id, { spaceId: DEFAULT_SPACE_IDS.research });
    };
    const abaRes = await service.push(
      writer,
      makeRequest("cli_aba", [
        makeEnvelope("cli_aba", `doc:${abaDoc.id}`, {
          op: "prose.patch",
          documentId: abaDoc.id,
          baseVersion: abaDoc.version,
          baseContentSha256: sha256Hex("# before"),
          contentSha256: bodyPublicHash,
          contentBlobSha256: bodyPublicHash,
          referencedAttachmentIds: [],
        }),
      ]),
    );
    expect(abaRes.results[0]?.errorCode).toBe("NOT_FOUND");
    expect(reads).toEqual([bodyPublicHash]);
    expect(releases).toEqual([]);
    expect((await kernel.proseTree.getDocumentById(owner.workspaceId, abaDoc.id))?.contentMarkdown).toBe("# before");

    // 5. Partial batch commit: denied unit does not abort unrelated authorized unit.
    reads.length = 0;
    releases.length = 0;
    const hiddenDoc = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Hidden sibling",
      contentMarkdown: "# stay",
      tags: ["public"],
    });
    const okDocId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const partialRes = await service.push(
      writer,
      makeRequest("cli_partial", [
        makeEnvelope("cli_partial", `doc:${hiddenDoc.id}`, {
          op: "prose.patch",
          documentId: hiddenDoc.id,
          baseVersion: hiddenDoc.version,
          baseContentSha256: sha256Hex("# stay"),
          contentSha256: bodyPublicHash,
          contentBlobSha256: bodyPublicHash,
          referencedAttachmentIds: [],
        }),
        makeEnvelope("cli_partial", `doc:${okDocId}`, {
          op: "object.upsert",
          entityType: "document",
          entityId: okDocId,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.inbox,
            kind: "article",
            title: "Authorized sibling",
            contentBlobSha256: bodyPublicHash,
            tags: ["public"],
            pinned: false,
          },
        }),
      ]),
    );
    expect(partialRes.results.map((r) => r.status)).toEqual(["rejected", "applied"]);
    expect(partialRes.results[0]?.errorCode).toBe("NOT_FOUND");
    expect(reads).toEqual([bodyPublicHash]);
    expect(releases).toEqual([bodyPublicHash]);
    expect((await kernel.proseTree.getDocumentById(owner.workspaceId, okDocId))?.contentMarkdown).toBe(bodyPublic);

    // 6. Replay check still runs first in commit even when prepare observed a denied target.
    reads.length = 0;
    releases.length = 0;
    const origGetDoc = kernel.proseTree.getDocumentById.bind(kernel.proseTree);
    const replayMutationId = "mut_replay_after_deny";
    const replayClientId = "cli_replay_after_deny";
    const cachedResult = {
      mutationId: replayMutationId,
      status: "applied" as const,
      entityType: "document" as const,
      entityId: hiddenDoc.id,
      canonicalEntityId: hiddenDoc.id,
      newVersion: 1,
    };
    const { buildScopedIdempotencyClientKey } = await import("./sync-push-aliases.ts");
    const scopedKey = buildScopedIdempotencyClientKey(writer, replayClientId);
    let intercepted = false;
    kernel.proseTree.getDocumentById = async (...args) => {
      if (!intercepted && args[1] === hiddenDoc.id) {
        intercepted = true;
        await kernel.syncAudit.saveAppliedMutation(writer.workspaceId, {
          clientId: scopedKey,
          mutationId: replayMutationId,
          clientSeq: 1,
          status: "applied",
          resultJson: JSON.stringify(cachedResult),
        });
        return null;
      }
      return origGetDoc(...args);
    };
    try {
      const replayRes = await service.push(
        writer,
        makeRequest(replayClientId, [
          makeEnvelope(
            replayClientId,
            `doc:${hiddenDoc.id}`,
            {
              op: "prose.patch",
              documentId: hiddenDoc.id,
              baseVersion: hiddenDoc.version,
              baseContentSha256: sha256Hex("# stay"),
              contentSha256: bodyPublicHash,
              contentBlobSha256: bodyPublicHash,
              referencedAttachmentIds: [],
            },
            { mutationId: replayMutationId },
          ),
        ]),
      );
      expect(replayRes.results[0]).toMatchObject({
        mutationId: replayMutationId,
        status: "applied",
        idempotentReplay: true,
      });
      expect(reads).toEqual([]);
      expect(releases).toEqual([]);
    } finally {
      kernel.proseTree.getDocumentById = origGetDoc;
    }

    // 7. Sequential group patch changing spaceId to hidden space marks target uncertain (0 reads on later patch).
    reads.length = 0;
    releases.length = 0;
    const moveDocId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const moveGroupRes = await service.push(
      writer,
      makeRequest("cli_move_hidden", [
        makeEnvelope(
          "cli_move_hidden",
          `doc:${moveDocId}`,
          {
            op: "object.upsert",
            entityType: "document",
            entityId: moveDocId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.inbox,
              kind: "article",
              title: "Move Hidden",
              contentMarkdown: "# start",
              tags: ["public"],
              pinned: false,
            },
          },
          { groupId: "grp_move_hidden" },
        ),
        makeEnvelope(
          "cli_move_hidden",
          `doc:${moveDocId}`,
          {
            op: "object.patch",
            entityType: "document",
            entityId: moveDocId,
            patch: { spaceId: DEFAULT_SPACE_IDS.research },
          },
          { groupId: "grp_move_hidden" },
        ),
        makeEnvelope(
          "cli_move_hidden",
          `doc:${moveDocId}`,
          {
            op: "prose.patch",
            documentId: moveDocId,
            baseVersion: 2,
            baseContentSha256: sha256Hex("# start"),
            contentSha256: bodyPublicHash,
            contentBlobSha256: bodyPublicHash,
            referencedAttachmentIds: [],
          },
          { groupId: "grp_move_hidden" },
        ),
      ]),
    );
    expect(moveGroupRes.results.every((r) => r.status === "rejected")).toBe(true);
    expect(reads).toEqual([]);
    expect(releases).toEqual([]);

    // 8. Authorized space move in a group updates pending target so the following staged patch succeeds.
    reads.length = 0;
    releases.length = 0;
    const moveOkDocId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const moveOkRes = await service.push(
      writer,
      makeRequest("cli_move_ok", [
        makeEnvelope(
          "cli_move_ok",
          `doc:${moveOkDocId}`,
          {
            op: "object.upsert",
            entityType: "document",
            entityId: moveOkDocId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.inbox,
              kind: "article",
              title: "Move Allowed",
              contentMarkdown: "# start",
              tags: ["public"],
              pinned: false,
            },
          },
          { groupId: "grp_move_ok" },
        ),
        makeEnvelope(
          "cli_move_ok",
          `doc:${moveOkDocId}`,
          {
            op: "object.patch",
            entityType: "document",
            entityId: moveOkDocId,
            patch: { spaceId: DEFAULT_SPACE_IDS.daily },
          },
          { groupId: "grp_move_ok" },
        ),
        makeEnvelope(
          "cli_move_ok",
          `doc:${moveOkDocId}`,
          {
            op: "prose.patch",
            documentId: moveOkDocId,
            baseVersion: 1,
            baseContentSha256: sha256Hex("# start"),
            contentSha256: bodyPublicHash,
            contentBlobSha256: bodyPublicHash,
            referencedAttachmentIds: [],
          },
          { groupId: "grp_move_ok" },
        ),
      ]),
    );
    expect(moveOkRes.results.map((r) => r.status)).toEqual(["applied", "applied", "merged"]);
    expect(reads).toEqual([bodyPublicHash]);
    expect(releases).toEqual([bodyPublicHash]);

    // 9. Staged create with disallowed inline #secret marks pending doc uncertain so sibling staged patch reads 0.
    reads.length = 0;
    releases.length = 0;
    const grpSecretDocId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const grpSecretRes = await service.push(
      writer,
      makeRequest("cli_grp_inline_secret", [
        makeEnvelope(
          "cli_grp_inline_secret",
          `doc:${grpSecretDocId}`,
          {
            op: "object.upsert",
            entityType: "document",
            entityId: grpSecretDocId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.inbox,
              kind: "article",
              title: "Staged secret",
              contentBlobSha256: bodySecretTagHash,
              tags: ["public"],
              pinned: false,
            },
          },
          { groupId: "grp_inline_secret" },
        ),
        makeEnvelope(
          "cli_grp_inline_secret",
          `doc:${grpSecretDocId}`,
          {
            op: "prose.patch",
            documentId: grpSecretDocId,
            baseVersion: 1,
            baseContentSha256: bodySecretTagHash,
            contentSha256: bodyPublicHash,
            contentBlobSha256: bodyPublicHash,
            referencedAttachmentIds: [],
          },
          { groupId: "grp_inline_secret" },
        ),
      ]),
    );
    expect(grpSecretRes.results.every((r) => r.status === "rejected")).toBe(true);
    expect(reads).toEqual([bodySecretTagHash]);
    expect(releases).toEqual([]);

    // 10. Direct staged-auth contract checks for same-ID ignore/collision, failed staged body, and absent hard_delete.
    const writableDoc = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "Writable existing",
      contentMarkdown: "# ok",
      tags: ["public"],
    });
    const ignoredCheck = await preflightStagedDocumentOp(kernel, writer, {
      op: "object.upsert",
      entityType: "document",
      entityId: writableDoc.id,
      payload: {
        spaceId: DEFAULT_SPACE_IDS.inbox,
        kind: "article",
        title: "Ignore",
        contentBlobSha256: bodyPublicHash,
        tags: ["public"],
        pinned: false,
      },
    });
    expect(ignoredCheck).toEqual({ kind: "ignored" });

    const collisionCheck = await preflightStagedDocumentOp(kernel, writer, {
      op: "object.upsert",
      entityType: "document",
      entityId: hiddenDoc.id,
      payload: {
        spaceId: DEFAULT_SPACE_IDS.inbox,
        kind: "article",
        title: "Collide",
        contentBlobSha256: bodyPublicHash,
        tags: ["public"],
        pinned: false,
      },
    });
    expect(collisionCheck.kind).toBe("denied");
    if (collisionCheck.kind === "denied") {
      expect(collisionCheck.errorCode).toBe("CONFLICT");
    }

    const groupCtx = createSyncGroupPrepareContext();
    const missingBodyId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const missingOp = {
      op: "object.upsert" as const,
      entityType: "document" as const,
      entityId: missingBodyId,
      payload: {
        spaceId: DEFAULT_SPACE_IDS.inbox,
        kind: "article" as const,
        title: "Missing body",
        contentBlobSha256: bodyPublicHash,
        tags: ["public"],
        pinned: false,
      },
    };
    const missingPreflight = await preflightStagedDocumentOp(kernel, writer, missingOp, groupCtx);
    await recordPendingDocumentUpsertState(
      kernel,
      writer,
      missingOp,
      missingPreflight,
      { kind: "missing", sha256: bodyPublicHash },
      groupCtx,
    );
    expect(groupCtx.pendingDocumentTargets.get(missingBodyId)).toEqual({ kind: "uncertain" });

    const absentDocId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    await recordPendingDocumentLifecycleState(
      kernel,
      owner,
      {
        op: "object.lifecycle",
        entityType: "document",
        entityId: absentDocId,
        transition: "hard_delete",
        transitionParams: { expectedTrashGeneration: "00000000-0000-4000-8000-000000000003" },
      },
      groupCtx,
    );
    expect(groupCtx.pendingDocumentTargets.get(absentDocId)).toEqual({ kind: "deleted" });
  });

  test("enforces two-phase inline-only tag checks across empty allowlist, explicit disallowed, tagless body, and group creates", async () => {
    const bodyWork = "Body with #work inline tag";
    const bodyWorkHash = sha256Hex(bodyWork);
    const bodyTagless = "Body without any tags";
    const bodyTaglessHash = sha256Hex(bodyTagless);
    const bodyPatched = "Updated body with #work tag";
    const bodyPatchedHash = sha256Hex(bodyPatched);
    const { kernel, service, reads, releases } = await setupPush(
      new Map([
        [bodyWorkHash, bodyWork],
        [bodyTaglessHash, bodyTagless],
        [bodyPatchedHash, bodyPatched],
      ]),
    );

    const workWriter = makeScopedPrincipal(
      { permission: "write", spaceIds: [DEFAULT_SPACE_IDS.research], tagAllowlist: ["work"] },
      { tokenId: "tok_inline_matrix_work" },
    );
    const emptyTagWriter = makeScopedPrincipal(
      { permission: "write", spaceIds: [DEFAULT_SPACE_IDS.research], tagAllowlist: [] },
      { tokenId: "tok_inline_matrix_empty" },
    );
    const appendOnlyTagWriter = makeScopedPrincipal(
      { permission: "append", spaceIds: [DEFAULT_SPACE_IDS.research], tagAllowlist: ["work"] },
      { tokenId: "tok_inline_matrix_append" },
    );
    const trustRestrictedTagWriter = makeScopedPrincipal(
      {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        tagAllowlist: ["work"],
        allowedTrustTiers: ["external_clip"],
      },
      { tokenId: "tok_inline_matrix_trust" },
    );

    // Non-empty tagAllowlist with append-only permission or disallowed trust tier rejects with 0 reads.
    for (const [label, restrictedPrincipal] of [
      ["append", appendOnlyTagWriter],
      ["trust", trustRestrictedTagWriter],
    ] as const) {
      const deniedId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
      const deniedRes = await service.push(
        restrictedPrincipal,
        makeRequest(`cli_deferred_${label}`, [
          makeEnvelope(`cli_deferred_${label}`, `doc:${deniedId}`, {
            op: "object.upsert",
            entityType: "document",
            entityId: deniedId,
            payload: {
              kind: "article",
              title: `Deferred denied ${label}`,
              spaceId: DEFAULT_SPACE_IDS.research,
              pinned: false,
              tags: [],
              contentBlobSha256: bodyWorkHash,
            },
          }),
        ]),
      );
      expect(deniedRes.results[0]).toMatchObject({ status: "rejected", errorCode: "FORBIDDEN" });
      expect(reads).toEqual([]);
      expect(releases).toEqual([]);
    }

    // Empty tagAllowlist rejects before any staged read.
    const emptyId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const emptyRes = await service.push(
      emptyTagWriter,
      makeRequest("cli_empty_tags", [
        makeEnvelope("cli_empty_tags", `doc:${emptyId}`, {
          op: "object.upsert",
          entityType: "document",
          entityId: emptyId,
          payload: {
            kind: "article",
            title: "Empty allowlist",
            spaceId: DEFAULT_SPACE_IDS.research,
            pinned: false,
            tags: [],
            contentBlobSha256: bodyWorkHash,
          },
        }),
      ]),
    );
    expect(emptyRes.results[0]).toMatchObject({ status: "rejected", errorCode: "FORBIDDEN" });
    expect(reads).toEqual([]);
    expect(releases).toEqual([]);

    // Explicit disallowed tag rejects before any staged read even when body contains #work.
    const explicitDeniedId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const explicitDeniedRes = await service.push(
      workWriter,
      makeRequest("cli_explicit_denied", [
        makeEnvelope("cli_explicit_denied", `doc:${explicitDeniedId}`, {
          op: "object.upsert",
          entityType: "document",
          entityId: explicitDeniedId,
          payload: {
            kind: "article",
            title: "Explicit denied",
            spaceId: DEFAULT_SPACE_IDS.research,
            pinned: false,
            tags: ["secret"],
            contentBlobSha256: bodyWorkHash,
          },
        }),
      ]),
    );
    expect(explicitDeniedRes.results[0]).toMatchObject({ status: "rejected", errorCode: "FORBIDDEN" });
    expect(reads).toEqual([]);
    expect(releases).toEqual([]);

    // Tagless staged body with tags=[] fails at commit with 0 release and marks sibling patch uncertain (0 reads).
    const taglessId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const taglessRes = await service.push(
      workWriter,
      makeRequest("cli_tagless_grp", [
        makeEnvelope(
          "cli_tagless_grp",
          `doc:${taglessId}`,
          {
            op: "object.upsert",
            entityType: "document",
            entityId: taglessId,
            payload: {
              kind: "article",
              title: "Tagless",
              spaceId: DEFAULT_SPACE_IDS.research,
              pinned: false,
              tags: [],
              contentBlobSha256: bodyTaglessHash,
            },
          },
          { groupId: "grp_tagless" },
        ),
        makeEnvelope(
          "cli_tagless_grp",
          `doc:${taglessId}`,
          {
            op: "prose.patch",
            documentId: taglessId,
            baseVersion: 1,
            baseContentSha256: bodyTaglessHash,
            contentSha256: bodyPatchedHash,
            contentBlobSha256: bodyPatchedHash,
            referencedAttachmentIds: [],
          },
          { groupId: "grp_tagless" },
        ),
      ]),
    );
    expect(taglessRes.results.every((r) => r.status === "rejected")).toBe(true);
    expect(taglessRes.results[0]?.errorCode).toBe("FORBIDDEN");
    expect(reads).toEqual([bodyTaglessHash]);
    expect(releases).toEqual([]);
    expect(await kernel.proseTree.getDocumentById(workWriter.workspaceId, taglessId)).toBeNull();

    // Group inline create with tags=[] and #work projects real effective tags to sibling staged patch.
    reads.length = 0;
    releases.length = 0;
    const inlineGrpId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const inlineGrpRes = await service.push(
      workWriter,
      makeRequest("cli_inline_grp_ok", [
        makeEnvelope(
          "cli_inline_grp_ok",
          `doc:${inlineGrpId}`,
          {
            op: "object.upsert",
            entityType: "document",
            entityId: inlineGrpId,
            payload: {
              kind: "article",
              title: "Inline #work group",
              spaceId: DEFAULT_SPACE_IDS.research,
              pinned: false,
              tags: [],
              contentMarkdown: bodyWork,
            },
          },
          { groupId: "grp_inline_ok" },
        ),
        makeEnvelope(
          "cli_inline_grp_ok",
          `doc:${inlineGrpId}`,
          {
            op: "prose.patch",
            documentId: inlineGrpId,
            baseVersion: 1,
            baseContentSha256: bodyWorkHash,
            contentSha256: bodyPatchedHash,
            contentBlobSha256: bodyPatchedHash,
            referencedAttachmentIds: [],
          },
          { groupId: "grp_inline_ok" },
        ),
      ]),
    );
    expect(inlineGrpRes.results.map((r) => r.status)).toEqual(["applied", "applied"]);
    expect(reads).toEqual([bodyPatchedHash]);
    expect(releases).toEqual([bodyPatchedHash]);

    // Group staged create with tags=[] and #work projects real effective tags to sibling staged patch.
    reads.length = 0;
    releases.length = 0;
    const stagedGrpId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const stagedGrpRes = await service.push(
      workWriter,
      makeRequest("cli_staged_grp_ok", [
        makeEnvelope(
          "cli_staged_grp_ok",
          `doc:${stagedGrpId}`,
          {
            op: "object.upsert",
            entityType: "document",
            entityId: stagedGrpId,
            payload: {
              kind: "article",
              title: "Staged #work group",
              spaceId: DEFAULT_SPACE_IDS.research,
              pinned: false,
              tags: [],
              contentBlobSha256: bodyWorkHash,
            },
          },
          { groupId: "grp_staged_ok" },
        ),
        makeEnvelope(
          "cli_staged_grp_ok",
          `doc:${stagedGrpId}`,
          {
            op: "prose.patch",
            documentId: stagedGrpId,
            baseVersion: 1,
            baseContentSha256: bodyWorkHash,
            contentSha256: bodyPatchedHash,
            contentBlobSha256: bodyPatchedHash,
            referencedAttachmentIds: [],
          },
          { groupId: "grp_staged_ok" },
        ),
      ]),
    );
    expect(stagedGrpRes.results.map((r) => r.status)).toEqual(["applied", "applied"]);
    expect(reads).toEqual([bodyWorkHash, bodyPatchedHash]);
    expect(releases).toEqual([bodyWorkHash, bodyPatchedHash]);
  });

  test("covers daily redirect undefined tags, budget_exceeded redirect uncertainty, missing spaceId patch, and conflict group rollback", async () => {
    const body = "Redirect body #work";
    const bodyHash = sha256Hex(body);
    const { kernel, services, service, reads, releases } = await setupPush(new Map([[bodyHash, body]]));
    const owner = makeOwnerPrincipal();
    const spaces = await kernel.getCachedWorkspaceSpaces(owner.workspaceId);
    expect(
      assertDailyRedirectTagsAllowed(
        owner,
        DEFAULT_SPACE_IDS.inbox,
        ["public"],
        undefined,
        "owner_authored",
        spaces,
      ),
    ).toBeUndefined();

    const canonical = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "2099-06-01",
      dailyDate: "2099-06-01",
      contentMarkdown: "# canonical",
      tags: ["public"],
    });
    const ctx = createSyncGroupPrepareContext();
    const aliasDocId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    await recordPendingDocumentUpsertState(
      kernel,
      owner,
      {
        op: "object.upsert",
        entityType: "document",
        entityId: aliasDocId,
        payload: {
          spaceId: DEFAULT_SPACE_IDS.inbox,
          kind: "article",
          title: "Alias redirect",
          dailyDate: "2099-06-01",
          tags: [],
          pinned: false,
          contentBlobSha256: bodyHash,
        },
      },
      {
        kind: "authorized",
        targetDocId: canonical.id,
        redirectTo: {
          clientEntityId: aliasDocId,
          canonicalEntityId: canonical.id,
          dailyDate: "2099-06-01",
        },
      },
      { kind: "budget_exceeded", sha256: bodyHash, maxBytes: 4 },
      ctx,
    );
    expect(ctx.pendingDocumentTargets.get(aliasDocId)).toEqual({ kind: "uncertain" });
    expect(ctx.pendingDocumentTargets.get(canonical.id)).toEqual({ kind: "uncertain" });

    await recordPendingDocumentPatchState(
      kernel,
      owner,
      {
        op: "object.patch",
        entityType: "document",
        entityId: canonical.id,
        patch: { spaceId: asSpaceId("spc_missing_target_123456") },
      },
      ctx,
    );
    expect(ctx.pendingDocumentTargets.get(canonical.id)).toEqual({ kind: "uncertain" });

    // A metadata conflict inside an atomic group must roll back earlier created rows.
    const rollbackDocId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const conflictGrpRes = await service.push(
      owner,
      makeRequest("cli_conflict_rollback", [
        makeEnvelope(
          "cli_conflict_rollback",
          `doc:${rollbackDocId}`,
          {
            op: "object.upsert",
            entityType: "document",
            entityId: rollbackDocId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.inbox,
              kind: "article",
              title: "Should rollback",
              contentMarkdown: "# transient",
              tags: [],
              pinned: false,
            },
          },
          { groupId: "grp_conflict_rollback" },
        ),
        makeEnvelope(
          "cli_conflict_rollback",
          `doc:${canonical.id}`,
          {
            op: "object.patch",
            entityType: "document",
            entityId: canonical.id,
            expectedVersion: 999,
            patch: { title: "Conflict" },
          },
          { groupId: "grp_conflict_rollback" },
        ),
      ]),
    );
    expect(conflictGrpRes.results.map((r) => r.status)).toEqual(["rejected", "conflict"]);
    expect(await kernel.proseTree.getDocumentById(owner.workspaceId, rollbackDocId)).toBeNull();
    expect(reads).toEqual([]);
    expect(releases).toEqual([]);
  });

  test("staged-auth preserves sibling pending daily dates on trash, skips trashed daily redirect, and projects inline tags", async () => {
    const { kernel } = await setupPush(new Map());
    const owner = makeOwnerPrincipal();
    const groupCtx = createSyncGroupPrepareContext();
    const dailyA = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const dailyB = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const inlineDoc = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const replacementDailyA = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));

    // Inline markdown projects #work into createdTarget.tags.
    const inlinePreflight = await preflightStagedDocumentOp(
      kernel,
      owner,
      {
        op: "object.upsert",
        entityType: "document",
        entityId: inlineDoc,
        payload: {
          spaceId: DEFAULT_SPACE_IDS.research,
          kind: "article",
          title: "Inline tag doc",
          contentMarkdown: "Body with #work",
          tags: ["public"],
          pinned: false,
        },
      },
      groupCtx,
    );
    expect(inlinePreflight.kind).toBe("authorized");
    if (inlinePreflight.kind === "authorized") {
      expect(inlinePreflight.createdTarget?.tags).toEqual(["public", "work"]);
    }

    // Track two distinct pending daily dates, then trash only dailyA.
    groupCtx.pendingDailyDocIdByDate.set("2026-09-01", dailyA);
    groupCtx.pendingDailyDocIdByDate.set("2026-09-02", dailyB);
    groupCtx.pendingDocumentTargets.set(dailyA, {
      kind: "present",
      spaceId: DEFAULT_SPACE_IDS.research,
      tags: [],
      trustTier: "owner_authored",
      docKind: "outline",
      trashed: false,
    });
    groupCtx.pendingDocumentTargets.set(dailyB, {
      kind: "present",
      spaceId: DEFAULT_SPACE_IDS.research,
      tags: [],
      trustTier: "owner_authored",
      docKind: "outline",
      trashed: false,
    });

    await recordPendingDocumentLifecycleState(
      kernel,
      owner,
      { op: "object.lifecycle", entityType: "document", entityId: dailyA, transition: "trash" },
      groupCtx,
    );
    expect(groupCtx.pendingDailyDocIdByDate.has("2026-09-01")).toBe(false);
    expect(groupCtx.pendingDailyDocIdByDate.get("2026-09-02")).toBe(dailyB);

    // Re-register trashed dailyA for date 2026-09-01: upsert must NOT redirect to a trashed daily.
    groupCtx.pendingDailyDocIdByDate.set("2026-09-01", dailyA);
    const afterTrashPreflight = await preflightStagedDocumentOp(
      kernel,
      owner,
      {
        op: "object.upsert",
        entityType: "document",
        entityId: replacementDailyA,
        payload: {
          spaceId: DEFAULT_SPACE_IDS.research,
          kind: "outline",
          title: "Fresh Daily",
          dailyDate: "2026-09-01",
          contentMarkdown: "",
          tags: [],
          pinned: false,
        },
      },
      groupCtx,
    );
    expect(afterTrashPreflight.kind).toBe("authorized");
    if (afterTrashPreflight.kind === "authorized") {
      expect(afterTrashPreflight.redirectTo).toBeUndefined();
      expect(afterTrashPreflight.targetDocId).toBe(replacementDailyA);
    }
  });
});

async function withTemporaryEnv(
  overrides: Readonly<Record<string, string | undefined>>,
  fn: () => Promise<void>,
): Promise<void> {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(overrides)) {
    previous.set(key, process.env[key]);
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  try {
    await fn();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

function s3Env(overrides: Readonly<Record<string, string | undefined>> = {}) {
  return {
    INKADE_BLOB_DRIVER: "s3",
    INKADE_BLOB_S3_ENDPOINT: "https://s3.example.com",
    INKADE_BLOB_S3_BUCKET: "my-bucket",
    INKADE_BLOB_S3_ACCESS_KEY_ID: "AKIAIOSFODNN7EXAMPLE",
    INKADE_BLOB_S3_SECRET_ACCESS_KEY: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    ...overrides,
  };
}

describe("A4a.2 sync-staging isolation from S3 blob store", () => {
  test("INKADE_BLOB_DRIVER=s3 keeps SyncBlobStore local in a custom sync-staging dir with zero S3ObjectStore calls", async () => {
    const calls: string[] = [];
    const unexpectedBlobStore: BlobObjectStore = {
      driver: "s3",
      putIfAbsent: () => {
        calls.push("putIfAbsent");
        return Promise.reject(new Error("unexpected S3 putIfAbsent"));
      },
      getBytes: () => {
        calls.push("getBytes");
        return Promise.reject(new Error("unexpected S3 getBytes"));
      },
      openReadStream: () => {
        calls.push("openReadStream");
        return Promise.reject(new Error("unexpected S3 openReadStream"));
      },
      head: () => {
        calls.push("head");
        return Promise.reject(new Error("unexpected S3 head"));
      },
      deleteObject: () => {
        calls.push("deleteObject");
        return Promise.reject(new Error("unexpected S3 deleteObject"));
      },
    };
    await withTempDir(async (dir) => {
      const dataDir = join(dir, "data");
      const customStaging = join(dir, "custom-staging");
      await withTemporaryEnv(
        s3Env({ INKADE_SYNC_STAGING_DIR: customStaging }),
        async () => {
          const harness = await createTestApp({
            prefix: "inkade-s3-sync-staging-",
            dbPath: join(dir, "inkade.db"),
            dataDir,
            blobStore: unexpectedBlobStore,
          });
          try {
            const store = harness.instance.services.syncBlobStore;
            const actorKey = "user:usr_sync_staging_s3";
            const markdown = "# Local sync staging under S3 driver\n" + "x".repeat(500);
            const bytes = new TextEncoder().encode(markdown);
            const sha256 = sha256Hex(bytes);
            const key = { workspaceId: "ws_default", actorKey, sha256 };
            const put = await store.putChunk(key, 0, 1, bytes);
            expect(put.complete).toBe(true);
            const expectedBlobDir = join(
              customStaging,
              "ws_default",
              sha256Hex(actorKey),
              sha256,
            );
            expect(existsSync(join(expectedBlobDir, "assembled.bin"))).toBe(true);
            expect(existsSync(join(dataDir, "sync-blobs"))).toBe(false);
            expect(existsSync(join(dataDir, "sync-staging"))).toBe(false);

            const read = await store.readAssembledUtf8(key);
            expect(read?.markdown).toBe(markdown);
            if (read === null) throw new Error("Expected staged sync blob");
            expect(await store.releaseAssembledBlob(read.receipt)).toBe(true);
            expect(existsSync(expectedBlobDir)).toBe(false);
            expect(calls).toEqual([]);
          } finally {
            await harness.cleanup();
          }
        },
      );
    });
  });

  test("non-empty <dataDir>/sync-blobs still fails closed at startup under INKADE_BLOB_DRIVER=s3", async () => {
    await withTempDir(async (dir) => {
      const dataDir = join(dir, "data");
      const legacyFile = join(dataDir, "sync-blobs", "ws_default", "a".repeat(64), "meta.json");
      mkdirSync(join(dataDir, "sync-blobs", "ws_default", "a".repeat(64)), { recursive: true });
      writeFileSync(legacyFile, '{"legacy":true}');
      await withTemporaryEnv(
        s3Env({ INKADE_SYNC_STAGING_DIR: join(dir, "custom-staging") }),
        async () => {
          const app = createInkadeApp({
            dbPath: join(dir, "inkade.db"),
            dataDir,
            localAutoAuth: true,
            authSecret: STRONG_SECRET,
            enableBriefingScheduler: false,
            enableCalendarRefreshScheduler: false,
          });
          try {
            const startupError = await app.ready.then(
              () => null,
              (err: unknown) => err,
            );
            expect(startupError).toBeInstanceOf(Error);
            expect((startupError as Error).message).toMatch(/Legacy sync staging/i);
            const health = await app.app.request("http://localhost/api/v1/health");
            expect(health.status).toBe(503);
            await health.arrayBuffer();
          } finally {
            await app.shutdown({ graceMs: 500 });
          }
          expect(existsSync(legacyFile)).toBe(true);
          expect(await readFile(legacyFile, "utf8")).toBe('{"legacy":true}');
        },
      );
    });
  });
});
