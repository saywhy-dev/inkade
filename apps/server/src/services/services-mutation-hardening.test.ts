import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { asDocumentAssetId, asDocumentId, parseDocumentOnceCached } from "@inkade/core";
import { createDocumentInternalOp, scaffoldDocumentOp } from "./document/create.ts";
import { patchDocumentSectionOp, preparePatchDocumentSectionOp } from "./document/patch-section.ts";
import {
  ASYNC_FTS_THRESHOLD_CHARS,
  createInkadeDbKernel,
  createSqliteDatabase,
  DEFAULT_SPACE_IDS,
  DEFAULT_WORKSPACE_ID,
  seedDefaultWorkspace,
  type PendingIndexJobRow,
} from "@inkade/db";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  cleanupAllTestServers,
  createTestApp,
  expectInkadeError,
  makeOwnerPrincipal,
  makeScopedPrincipal,
  registerAutoCleanup,
} from "../test/harness.ts";
import { FtsIndexJobRunner } from "./fts-index-job-runner.ts";
import type { JobQueuePort } from "./worker/job-queue-port.ts";

afterEach(cleanupAllTestServers);
registerAutoCleanup();

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function makeFakeJob(id: string, leaseToken: string | null = "lease_1"): PendingIndexJobRow {
  return {
    entityKey: `doc:${id}`,
    workspaceId: DEFAULT_WORKSPACE_ID,
    entityType: "document",
    entityId: id,
    scopeRootId: id,
    spaceId: DEFAULT_SPACE_IDS.research,
    targetVersion: 1,
    trashedAt: null,
    status: "pending",
    attempts: 1,
    nextRetryAt: new Date(0).toISOString(),
    lastError: null,
    leaseToken,
    leaseOwner: "test-owner",
    leaseUntil: new Date(Date.now() + 60_000).toISOString(),
    enqueuedAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
  };
}

describe("FtsIndexJobRunner mutation hardening (mock queue)", () => {
  test("L235/L255/L278/L340/L373 enforce batchSize bound, no merge on 0 completed, release outcome, and completeFtsJob outcomes", async () => {
    const dir = makeTempDir("inkade-fts-mut-");
    const bundle = createSqliteDatabase(join(dir, "db.sqlite"), { useInlineMigrations: true });
    const kernel = createInkadeDbKernel(bundle.sqlite, bundle.db);
    await seedDefaultWorkspace(kernel, { mode: "structure_only" });

    try {
      // 1. L235: batchSize=1 claims exactly once even when queue always yields a job.
      let claimCount = 0;
      const batchQueue: JobQueuePort = {
        leaseOwner: "test-owner",
        leaseMs: 5_000,
        claimFtsJobs: () => {
          claimCount += 1;
          return Promise.resolve([makeFakeJob(`d_${claimCount}`, null)]);
        },
        heartbeatFtsJob: () => Promise.resolve(true),
        completeFtsJob: () => Promise.resolve("stale_version"),
        failFtsJob: () => Promise.resolve("retried"),
        releaseUnstartedFtsJobLease: () => Promise.resolve(true),
        claimWorkerJobs: () => Promise.resolve([]),
        heartbeatWorkerJob: () => Promise.resolve(true),
        releaseUnstartedWorkerJobLease: () => Promise.resolve(true),
        completeWorkerJob: () => Promise.resolve("completed"),
        failWorkerJob: () => Promise.resolve("retried"),
        getWorkerJob: () => Promise.resolve(null),
        assertValidBlobJobLease: () => Promise.resolve(true),
        assertValidFtsJobLease: () => Promise.resolve(true),
        loadPendingIndexJobDocumentPayloadByKey: () => Promise.resolve(null),
        pruneCompletedWorkerJobs: () => Promise.resolve(0),
      };
      const batchRunner = new FtsIndexJobRunner({
        kernel,
        computeJobRunner: { tokenizeForFts: (t) => Promise.resolve(t) },
        jobQueue: batchQueue,
        batchSize: 1,
        pollIntervalMs: 0,
        enableIdleMerge: false,
      });
      await batchRunner.drain();
      expect(claimCount).toBe(1);
      await batchRunner.stop();

      // 2. L255 & L340: 0 completed jobs (stale_doc_removed / lease_expired / stale_version) never schedule idle merge.
      const outcomesNoPayload = ["stale_doc_removed", "lease_expired", "stale_version"] as const;
      let outcomeIdx = 0;
      let deliveredOnce = false;
      const loadSpy = spyOn(kernel.searchRag, "loadPendingIndexJobDocumentPayload").mockResolvedValue(null);
      const countSpy = spyOn(kernel.searchRag, "countPendingIndexJobs").mockResolvedValue(0);
      const noPayloadQueue: JobQueuePort = {
        ...batchQueue,
        claimFtsJobs: () => {
          if (deliveredOnce) return Promise.resolve([]);
          deliveredOnce = true;
          return Promise.resolve([makeFakeJob("no_payload", "tok_np")]);
        },
        completeFtsJob: () => Promise.resolve(outcomesNoPayload[outcomeIdx]!),
      };
      for (outcomeIdx = 0; outcomeIdx < outcomesNoPayload.length; outcomeIdx += 1) {
        deliveredOnce = false;
        const r = new FtsIndexJobRunner({
          kernel,
          computeJobRunner: { tokenizeForFts: (t) => Promise.resolve(t) },
          jobQueue: noPayloadQueue,
          pollIntervalMs: 0,
          enableIdleMerge: true,
          mergeIdleDelayMs: 5,
        });
        await r.drain();
        await Bun.sleep(25);
        const s = r.getStats();
        expect(s.mergesExecuted).toBe(0);
        if (outcomesNoPayload[outcomeIdx] === "stale_doc_removed") {
          expect(s.staleRemoved).toBe(1);
          expect(s.leaseExpired).toBe(0);
        } else if (outcomesNoPayload[outcomeIdx] === "lease_expired") {
          expect(s.staleRemoved).toBe(0);
          expect(s.leaseExpired).toBe(1);
        } else {
          expect(s.staleRemoved).toBe(0);
          expect(s.leaseExpired).toBe(0);
        }
        await r.stop();
      }
      loadSpy.mockRestore();
      countSpy.mockRestore();

      // 3. L373: payload present, completeFtsJob returns stale_doc_removed / lease_expired / stale_version.
      const fakePayload = {
        entityKey: "doc:doc_p",
        workspaceId: DEFAULT_WORKSPACE_ID,
        entityType: "document" as const,
        entitySubtype: "article" as const,
        entityId: asDocumentId("doc_p"),
        scopeRootId: "doc_p",
        spaceId: DEFAULT_SPACE_IDS.research,
        version: 1,
        trustTier: "owner_authored" as const,
        updatedAt: new Date().toISOString(),
        title: "Title",
        body: "Body",
      };
      const payloadSpy = spyOn(kernel.searchRag, "loadPendingIndexJobDocumentPayload").mockResolvedValue(fakePayload);
      for (outcomeIdx = 0; outcomeIdx < outcomesNoPayload.length; outcomeIdx += 1) {
        deliveredOnce = false;
        const r = new FtsIndexJobRunner({
          kernel,
          computeJobRunner: { tokenizeForFts: (t) => Promise.resolve(t) },
          jobQueue: noPayloadQueue,
          pollIntervalMs: 0,
          enableIdleMerge: false,
        });
        await r.drain();
        const s = r.getStats();
        if (outcomesNoPayload[outcomeIdx] === "stale_doc_removed") {
          expect(s.staleRemoved).toBe(1);
          expect(s.leaseExpired).toBe(0);
        } else if (outcomesNoPayload[outcomeIdx] === "lease_expired") {
          expect(s.staleRemoved).toBe(0);
          expect(s.leaseExpired).toBe(1);
        } else {
          expect(s.staleRemoved).toBe(0);
          expect(s.leaseExpired).toBe(0);
        }
        await r.stop();
      }
      payloadSpy.mockRestore();

      // 4. L278: pause() mid-load with released=true leaves leaseExpired=0; released=false increments leaseExpired=1.
      for (const released of [true, false]) {
        deliveredOnce = false;
        let runnerRef: FtsIndexJobRunner | null = null;
        const releaseSpy = spyOn(kernel.searchRag, "loadPendingIndexJobDocumentPayload").mockImplementation(() => {
          runnerRef?.pause();
          return Promise.resolve(null);
        });
        const releaseQueue: JobQueuePort = {
          ...batchQueue,
          claimFtsJobs: () => {
            if (deliveredOnce) return Promise.resolve([]);
            deliveredOnce = true;
            return Promise.resolve([makeFakeJob("rel_job", "tok_rel")]);
          },
          releaseUnstartedFtsJobLease: () => Promise.resolve(released),
        };
        runnerRef = new FtsIndexJobRunner({
          kernel,
          computeJobRunner: { tokenizeForFts: (t) => Promise.resolve(t) },
          jobQueue: releaseQueue,
          pollIntervalMs: 0,
          enableIdleMerge: false,
        });
        await runnerRef.drain();
        expect(runnerRef.getStats().leaseExpired).toBe(released ? 0 : 1);
        await runnerRef.stop();
        releaseSpy.mockRestore();
      }

      // 5. Ensure ASYNC_FTS_THRESHOLD_CHARS stays referenced cleanly if unused.
      expect(ASYNC_FTS_THRESHOLD_CHARS).toBeGreaterThan(0);
    } finally {
      bundle.sqlite.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("AttachmentService mutation hardening", () => {
  test("L183/L194 createUploadSpec validates byteSize bounds and trims mimeType", async () => {
    const harness = await createTestApp({
      prefix: "inkade-att-mut-",
      inMemory: true,
      seedMode: "structure_only",
    });
    const owner = makeOwnerPrincipal();
    const { attachment } = harness.instance.services;

    const spec = await attachment.createUploadSpec(owner, {
      filename: "note.txt",
      mimeType: "  text/plain  ",
      byteSize: 128,
    });
    expect(spec.mimeType).toBe("text/plain");
    expect(spec.maxBytes).toBeGreaterThan(128);

    const exact = await attachment.createUploadSpec(owner, {
      filename: "exact.bin",
      mimeType: "   ",
      byteSize: spec.maxBytes,
    });
    expect(exact.mimeType).toBe("application/octet-stream");

    await expectInkadeError(
      attachment.createUploadSpec(owner, {
        filename: "too-big.bin",
        byteSize: spec.maxBytes + 1,
      }),
      { code: "VALIDATION_ERROR" },
    );

    const noSize = await attachment.createUploadSpec(owner, {
      filename: "nosize.bin",
    });
    expect(noSize.mimeType).toBe("application/octet-stream");
  });
});

describe("EntityLinkService mutation hardening", () => {
  test("filters trashed/hidden src & redacts unreadable/trashed dst; updateLink skips dst auth when unchanged; deleteLink preserves non-hidden errors", async () => {
    const harness = await createTestApp({
      prefix: "inkade-link-mut-",
      inMemory: true,
      seedMode: "structure_only",
    });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const ws = owner.workspaceId;

    const research = DEFAULT_SPACE_IDS.research;
    const inbox = DEFAULT_SPACE_IDS.inbox;

    const docA = await services.document.createDocument(owner, {
      spaceId: research,
      kind: "article",
      title: "Link Src",
      contentMarkdown: "a",
    });
    const docB = await services.document.createDocument(owner, {
      spaceId: research,
      kind: "article",
      title: "Link Dst OK",
      contentMarkdown: "b",
    });
    const docHidden = await services.document.createDocument(owner, {
      spaceId: research,
      kind: "article",
      title: "Link Hidden",
      contentMarkdown: "h",
    });
    kernel.sqlite.query("UPDATE documents SET visibility = 'system_hidden' WHERE id = ?").run(docHidden.id);
    const docTrashed = await services.document.createDocument(owner, {
      spaceId: research,
      kind: "article",
      title: "Link Trashed",
      contentMarkdown: "t",
    });
    const taskTrashed = await kernel.work.createTask(ws, { spaceId: research, title: "Trashed task" });
    await kernel.object.createObjectType(ws, {
      typeId: "custom:link_mut_obj",
      name: "Link Mut",
      pluralName: "Link Muts",
      capabilities: ["links", "spaceScoped"],
    });
    const objTrashed = await kernel.object.createObject(ws, {
      typeId: "custom:link_mut_obj",
      title: "Trashed obj",
      spaceId: research,
    });
    const inboxDoc = await services.document.createDocument(owner, {
      spaceId: inbox,
      kind: "article",
      title: "Inbox dst",
      contentMarkdown: "i",
    });

    const linkOk = await services.entityLink.createLink(owner, {
      srcType: "document",
      srcId: docA.id,
      dstType: "document",
      dstId: docB.id,
      relationKind: "relates_to",
    });
    const linkToHidden = await services.entityLink.createLink(owner, {
      srcType: "document",
      srcId: docA.id,
      dstType: "document",
      dstId: docHidden.id,
      relationKind: "relates_to",
    }).catch(() => null);
    // Insert directly if createLink rejects hidden dst.
    const hiddenLink = linkToHidden ?? await kernel.object.createLink(ws, {
      srcType: "document",
      srcId: docA.id,
      srcSpaceId: research,
      dstType: "document",
      dstId: docHidden.id,
      dstSpaceId: research,
      relationKind: "relates_to",
    });
    const trashedDstLink = await services.entityLink.createLink(owner, {
      srcType: "document",
      srcId: docA.id,
      dstType: "document",
      dstId: docTrashed.id,
      relationKind: "relates_to",
    });
    const trashedSrcLink = await services.entityLink.createLink(owner, {
      srcType: "document",
      srcId: docTrashed.id,
      dstType: "document",
      dstId: docB.id,
      relationKind: "relates_to",
    });
    const taskLink = await services.entityLink.createLink(owner, {
      srcType: "task",
      srcId: taskTrashed.id,
      dstType: "document",
      dstId: docB.id,
      relationKind: "relates_to",
    });
    const objLink = await services.entityLink.createLink(owner, {
      srcType: "custom:link_mut_obj",
      srcId: objTrashed.id,
      dstType: "document",
      dstId: docB.id,
      relationKind: "relates_to",
    });
    const inboxDstLink = await services.entityLink.createLink(owner, {
      srcType: "document",
      srcId: docA.id,
      dstType: "document",
      dstId: inboxDoc.id,
      relationKind: "relates_to",
    });

    await kernel.proseTree.trashDocument(ws, docTrashed.id);
    await kernel.work.trashTaskTree(ws, taskTrashed.id);
    await kernel.object.trashObject(ws, objTrashed.id);

    const outgoing = await services.entityLink.listOutgoingLinks(owner, "document", docA.id);
    expect(outgoing.find((l) => l.id === hiddenLink.id)?.dstId).toBeNull();
    expect(outgoing.find((l) => l.id === trashedDstLink.id)?.dstId).toBeNull();
    expect(outgoing.find((l) => l.id === linkOk.id)?.dstId).toBe(docB.id);

    const all = await services.entityLink.listLinks(owner);
    expect(all.some((l) => l.id === trashedSrcLink.id)).toBe(false);
    expect(all.some((l) => l.id === taskLink.id)).toBe(false);
    expect(all.some((l) => l.id === objLink.id)).toBe(false);
    expect(all.find((l) => l.id === linkOk.id)?.dstId).toBe(docB.id);

    // L195/L206: scoped reader sees inboxDstLink redacted to dstId=null.
    const reader = makeScopedPrincipal({
      permission: "read",
      spaceIds: [research],
      includeDescendants: true,
      denyHardDelete: true,
    });
    const scopedOutgoing = await services.entityLink.listOutgoingLinks(reader, "document", docA.id);
    expect(scopedOutgoing.find((l) => l.id === inboxDstLink.id)?.dstId).toBeNull();

    // L395: updateLink changing only relationKind preserves dstSpaceId without re-authorizing dstId.
    const updatedRel = await services.entityLink.updateLink(owner, linkOk.id, {
      relationKind: "blocks",
    });
    expect(updatedRel.relationKind).toBe("blocks");
    expect(updatedRel.dstId).toBe(docB.id);

    // L52: deleteLink with non-hidden FORBIDDEN error preserves FORBIDDEN (not rewritten to NOT_FOUND).
    const readOnlyToken = makeScopedPrincipal({
      permission: "read",
      spaceIds: [research],
      includeDescendants: true,
      denyHardDelete: true,
    });
    await expectInkadeError(
      services.entityLink.deleteLink(readOnlyToken, linkOk.id),
      { code: "FORBIDDEN" },
    );

    // Missing source error converts to NOT_FOUND.
    await expectInkadeError(
      services.entityLink.deleteLink(owner, trashedSrcLink.id),
      { code: "NOT_FOUND" },
    );

    // L382: non-existent linkId throws NOT_FOUND.
    await expectInkadeError(
      services.entityLink.updateLink(owner, "lnk_does_not_exist" as never, { relationKind: "relates_to" }),
      { code: "NOT_FOUND" },
    );
  });
});

describe("PdfService mutation hardening", () => {
  test("L103/L106/L439/L553/L561 cover empty-page fallback, createCompanionNode=false, and skipping LLM on empty page", async () => {
    const harness = await createTestApp({
      prefix: "inkade-pdf-mut-",
      inMemory: true,
      seedMode: "structure_only",
    });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const ws = owner.workspaceId;

    const companion = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "PDF Companion",
      contentMarkdown: "",
    });
    const uploaded = await services.attachment.uploadAttachment(owner, {
      filename: "empty.pdf",
      mimeType: "application/pdf",
      bytes: new TextEncoder().encode("%PDF-1.4\n%%EOF\n"),
    });
    const asset = await kernel.blob.createDocumentAsset(ws, {
      id: asDocumentAssetId("ast_pdf_mut"),
      attachmentId: uploaded.attachment.id,
      companionDocumentId: companion.id,
      assetKind: "pdf",
      pageCount: 1,
      extractedPages: [{ page: 1, text: "   " }],
    });

    // Enable AI settings to verify L561: empty pageText must NOT call LLM.
    await kernel.workspaceAuth.upsertAiSettings(ws, {
      enabled: true,
      provider: "ollama",
      baseUrl: "http://127.0.0.1:1/v1",
      model: "nonexistent-model",
      apiKey: "",
    });

    // L103/L106/L561: zh-CN fallback returns "第 1 页未提取到可提炼文本。" and usedFallback=true.
    const zh = await services.pdf.distillPage(owner, asset.id, {
      page: 1,
      targetLanguage: "zh-CN",
    });
    expect(zh.usedFallback).toBe(true);
    expect(zh.summaryMarkdown).toBe("第 1 页未提取到可提炼文本。");

    const en = await services.pdf.distillPage(owner, asset.id, {
      page: 1,
      targetLanguage: "en-US",
    });
    expect(en.usedFallback).toBe(true);
    expect(en.summaryMarkdown).toBe("Page 1 has no extractable text.");

    // L439: createCompanionNode: false creates annotation with null createdNode.
    const ann = await services.pdf.createAnnotation(owner, asset.id, {
      page: 1,
      rects: [{ x: 0.1, y: 0.1, width: 0.2, height: 0.1 }],
      quote: "Hello",
      createCompanionNode: false,
    });
    expect(ann.createdNode).toBeNull();
    expect(ann.annotation.quote).toBe("Hello");

    // L553: asset without companionDocumentId rejects distillPage with VALIDATION_ERROR.
    const orphanAsset = await kernel.blob.createDocumentAsset(ws, {
      id: asDocumentAssetId("ast_pdf_no_comp"),
      attachmentId: uploaded.attachment.id,
      companionDocumentId: asDocumentId(companion.id),
      assetKind: "pdf",
      pageCount: 1,
      extractedPages: [],
    });
    kernel.sqlite.query("UPDATE document_assets SET companion_document_id = NULL WHERE id = ?").run(orphanAsset.id);
    await expectInkadeError(
      services.pdf.distillPage(owner, orphanAsset.id, { page: 1 }),
      { code: "VALIDATION_ERROR" },
    );
  });
});

describe("document/create.ts mutation hardening", () => {
  test("createDocumentInternalOp & scaffoldDocumentOp cover pre-parsed/empty markdown, computeJobRunner, and pending block counts", async () => {
    const harness = await createTestApp({
      prefix: "inkade-doc-create-mut-",
      inMemory: true,
      seedMode: "structure_only",
    });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    let parseCalls = 0;
    const deps = {
      kernel,
      auditService: services.audit,
      sseHub: { publish: () => undefined },
      computeJobRunner: {
        parseDocument: (md: string, opts?: { readonly priority?: string }) => {
          parseCalls += 1;
          expect(opts?.priority).toBe("interactive");
          return Promise.resolve(parseDocumentOnceCached(md));
        },
        tokenizeForFts: (t: string) => Promise.resolve(t),
      },
    };

    // 1. Pre-parsed document skips computeJobRunner.parseDocument even when contentMarkdown is non-empty (kills L50 && -> ||)
    const preParsed = parseDocumentOnceCached("# Pre\n\nBody");
    const preDoc = await createDocumentInternalOp(
      deps as never,
      owner,
      {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Preparsed",
        contentMarkdown: "# Pre\n\nBody",
      },
      { parsedDocument: preParsed, changeSummary: "preparsed", fallbackAction: "document.custom" },
    );
    expect(preDoc.title).toBe("Preparsed");
    expect(parseCalls).toBe(0);

    // 2. Empty contentMarkdown skips parseDocument too (kills L50 && -> ||)
    const emptyDoc = await createDocumentInternalOp(
      deps as never,
      owner,
      {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Empty",
        contentMarkdown: "",
      },
    );
    expect(emptyDoc.contentMarkdown).toBe("");
    expect(parseCalls).toBe(0);

    // 3. Non-empty unparsed markdown invokes computeJobRunner outside transaction
    const parsedDoc = await createDocumentInternalOp(
      deps as never,
      owner,
      {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Parsed",
        contentMarkdown: "# Parsed\n\nHello",
      },
      { requiredAction: "write" },
    );
    expect(parsedDoc.title).toBe("Parsed");
    expect(parseCalls).toBe(1);

    // 4. scaffoldDocumentOp handles singular and plural pending block summaries
    const oneSection = await scaffoldDocumentOp(deps as never, owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "One Pending",
      sections: [{ heading: "Overview" }],
    });
    expect(oneSection.contentMarkdown).toContain("Overview");

    const twoSections = await scaffoldDocumentOp(deps as never, owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Two Pending",
      slug: "two-pending",
      pinned: true,
      properties: { owner: "alice" },
      sections: [{ heading: "Part A" }, { heading: "Part B" }],
    });
    expect(twoSections.pinned).toBe(true);
    expect(twoSections.slug).toBe("two-pending");
  });
});

describe("document/patch-section.ts mutation hardening", () => {
  test("covers preparePatchDocumentSectionOp guards, preparedPatch validation, fences, typed blocks, and heading paths", async () => {
    const harness = await createTestApp({
      prefix: "inkade-doc-patch-mut-",
      inMemory: true,
      seedMode: "structure_only",
    });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const research = DEFAULT_SPACE_IDS.research;
    const inbox = DEFAULT_SPACE_IDS.inbox;

    let parseCalls = 0;
    const runner = {
      parseDocument: (md: string, opts?: { readonly priority?: string }) => {
        parseCalls += 1;
        expect(opts?.priority).toBe("interactive");
        return Promise.resolve(parseDocumentOnceCached(md));
      },
      tokenizeForFts: (t: string) => Promise.resolve(t),
    };
    const deps = {
      kernel,
      auditService: services.audit,
      sseHub: { publish: () => undefined },
      computeJobRunner: runner,
    };

    const article = await services.document.createDocument(owner, {
      spaceId: research,
      kind: "article",
      title: "Patch Target",
      contentMarkdown: [
        "# Top",
        "",
        "Intro with `inline code` span.",
        "",
        "```js",
        "const preserved = 1;",
        "```",
        "",
        "## Sub",
        "",
        "Original sub body.",
        "",
        "<!-- inkade:pending:p1 -->",
        "Placeholder",
        "<!-- /inkade:pending:p1 -->",
        "",
        "## Other",
        "",
        "Other body.",
        "",
      ].join("\n"),
    });
    const outline = await services.document.createDocument(owner, {
      spaceId: research,
      kind: "outline",
      title: "Outline Target",
      contentMarkdown: "",
    });
    const trashed = await services.document.createDocument(owner, {
      spaceId: research,
      kind: "article",
      title: "Trashed Target",
      contentMarkdown: "# Section\n\nBody",
    });
    await kernel.proseTree.trashDocument(owner.workspaceId, trashed.id);

    const readerInboxOnly = makeScopedPrincipal({
      permission: "write",
      spaceIds: [inbox],
      includeDescendants: true,
      denyHardDelete: true,
    });

    // preparePatchDocumentSectionOp guard branches (L197)
    expect(
      await preparePatchDocumentSectionOp(
        { kernel },
        owner,
        article.id,
        { headingPath: "Sub", markdown: "x" },
      ),
    ).toBeUndefined();
    expect(
      await preparePatchDocumentSectionOp(deps as never, owner, asDocumentId("doc_missing_patch"), {
        headingPath: "Sub",
        markdown: "x",
      }),
    ).toBeUndefined();
    expect(
      await preparePatchDocumentSectionOp(deps as never, owner, trashed.id, {
        headingPath: "Section",
        markdown: "x",
      }),
    ).toBeUndefined();
    expect(
      await preparePatchDocumentSectionOp(deps as never, owner, outline.id, {
        headingPath: "Sub",
        markdown: "x",
      }),
    ).toBeUndefined();
    expect(
      await preparePatchDocumentSectionOp(deps as never, readerInboxOnly, article.id, {
        headingPath: "Sub",
        markdown: "x",
      }),
    ).toBeUndefined();
    expect(
      await preparePatchDocumentSectionOp(deps as never, owner, article.id, {
        markdown: "missing target",
      }),
    ).toBeUndefined();
    expect(parseCalls).toBe(0);

    const prepared = await preparePatchDocumentSectionOp(deps as never, owner, article.id, {
      headingPath: ["Top", "Sub"],
      mode: "replace",
      markdown: "Prepared sub body.\n\n```inkade-view\nentity: task\nlayout: list\n```\n",
    });
    expect(prepared).toBeDefined();
    expect(prepared?.baseVersion).toBe(article.version);
    expect(parseCalls).toBe(1);

    // Mismatched baseVersion or markdown ignores preparedPatch (L279)
    const updateSpy = spyOn(kernel.proseTree, "updateDocument");
    const afterStaleVer = await patchDocumentSectionOp(
      deps as never,
      owner,
      article.id,
      {
        headingPath: ["Top", "Sub"],
        mode: "replace",
        markdown: "Prepared sub body.\n\n```inkade-view\nentity: task\nlayout: list\n```\n",
      },
      undefined,
      { ...prepared!, baseVersion: article.version + 99 },
    );
    expect(updateSpy.mock.calls.at(-1)?.[3]).not.toHaveProperty("parsedDocument");

    const preparedV2 = await preparePatchDocumentSectionOp(deps as never, owner, article.id, {
      headingPath: ["Top", "Sub"],
      mode: "replace",
      markdown: "Second sub body.",
    });
    expect(preparedV2?.baseVersion).toBe(afterStaleVer.version);

    await patchDocumentSectionOp(
      deps as never,
      owner,
      article.id,
      {
        headingPath: ["Top", "Sub"],
        mode: "replace",
        markdown: "Different sub body.",
      },
      undefined,
      preparedV2,
    );
    expect(updateSpy.mock.calls.at(-1)?.[3]).not.toHaveProperty("parsedDocument");

    const preparedV3 = await preparePatchDocumentSectionOp(deps as never, owner, article.id, {
      headingPath: ["Top", "Sub"],
      mode: "replace",
      markdown: "Final sub body with `code`.",
    });
    const afterExactPrepared = await patchDocumentSectionOp(
      deps as never,
      owner,
      article.id,
      {
        headingPath: ["Top", "Sub"],
        mode: "replace",
        markdown: "Final sub body with `code`.",
      },
      undefined,
      preparedV3,
    );
    expect(updateSpy.mock.calls.at(-1)?.[3]).toHaveProperty("parsedDocument", preparedV3!.parsed);
    updateSpy.mockRestore();

    // Invalid typed fences, blank task id, unclosed fence (L81)
    await expectInkadeError(
      patchDocumentSectionOp(deps as never, owner, article.id, {
        headingPath: "Other",
        markdown: "```inkade-view\nnot valid: [yaml\n```",
      }),
      { code: "VALIDATION_ERROR" },
    );
    await expectInkadeError(
      patchDocumentSectionOp(deps as never, owner, article.id, {
        headingPath: "Other",
        markdown: '```inkade-task\n{"id":"   ","title":"Bad"}\n```',
      }),
      { code: "VALIDATION_ERROR" },
    );
    await expectInkadeError(
      patchDocumentSectionOp(deps as never, owner, article.id, {
        headingPath: "Other",
        markdown: "```js\nconst unclosed = true;",
      }),
      { code: "VALIDATION_ERROR" },
    );

    // Non-matching multi-segment path with createIfMissing exercises L117 (path.length < segments.length)
    const afterMissingCreate = await patchDocumentSectionOp(deps as never, owner, article.id, {
      headingPath: ["Top", "Sub", "Deep"],
      mode: "replace",
      markdown: "Deep body.",
      createIfMissing: true,
    });
    expect(afterMissingCreate.contentMarkdown).toContain("Deep body.");

    // Guard errors on patchDocumentSectionOp
    await expectInkadeError(
      patchDocumentSectionOp(deps as never, owner, asDocumentId("doc_missing_patch"), {
        headingPath: "Other",
        markdown: "x",
      }),
      { code: "NOT_FOUND" },
    );
    await expectInkadeError(
      patchDocumentSectionOp(deps as never, owner, trashed.id, {
        headingPath: "Section",
        markdown: "x",
      }),
      { code: "CONFLICT" },
    );
    await expectInkadeError(
      patchDocumentSectionOp(deps as never, owner, outline.id, {
        headingPath: "Other",
        markdown: "x",
      }),
      { code: "VALIDATION_ERROR" },
    );
    await expectInkadeError(
      patchDocumentSectionOp(deps as never, readerInboxOnly, article.id, {
        headingPath: "Other",
        markdown: "x",
      }),
      { code: "NOT_FOUND" },
    );
    await expectInkadeError(
      patchDocumentSectionOp(deps as never, owner, article.id, {
        headingPath: "Other",
        markdown: "x",
        expectedVersion: afterExactPrepared.version,
      }),
      { code: "VERSION_CONFLICT" },
    );
    await expectInkadeError(
      patchDocumentSectionOp(deps as never, owner, article.id, {
        targetPendingId: "p_absent",
        markdown: "x",
      }),
      { code: "CONFLICT" },
    );
    await expectInkadeError(
      patchDocumentSectionOp(deps as never, owner, article.id, {
        markdown: "no target",
      }),
      { code: "VALIDATION_ERROR" },
    );

    // 4-space indented fence desyncs scanMarkdownCodeStructure vs remark extractToc:
    // matched.startOffset of `## Inside` falls inside the fence while matched.endOffset is outside,
    // exercising L41 (!== "fence"), L58 (return true), and L124 (|| vs &&).
    const desyncDoc = await services.document.createDocument(owner, {
      spaceId: research,
      kind: "article",
      title: "Fence Desync",
      contentMarkdown: "# Outer\n\n    ```js\n## Inside\n    ```\n\n## After\n\nTail.\n",
    });
    await expectInkadeError(
      patchDocumentSectionOp(deps as never, owner, desyncDoc.id, {
        headingPath: "Inside",
        mode: "append",
        markdown: "blocked",
      }),
      { code: "VALIDATION_ERROR", messageIncludes: "intersects a protected fenced code block" },
    );
  });
});
