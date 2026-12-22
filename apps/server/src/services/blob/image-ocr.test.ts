import { afterEach, describe, expect, test } from "bun:test";
import { asSpaceId, type DocumentId } from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import {
  cleanupAllTestServers,
  createTestApp,
  makeOwnerPrincipal,
  makeScopedPrincipal,
  registerAutoCleanup,
  startTestServer,
} from "../../test/harness.ts";
import {
  createWorkspaceImageOcrExtractor,
  isWorkspaceImageOcrConfigured,
  scheduleAttachmentImageOcrIfConfigured,
  type AttachmentImageOcrSchedulerTarget,
} from "./image-ocr.ts";
import { createLocalBlobObjectStore } from "./object-store.ts";
import { DefaultBlobProcessorRegistry } from "./processor-registry.ts";
import { createImageProcessor } from "./processor-types.ts";

afterEach(cleanupAllTestServers);
registerAutoCleanup();

function pngBytes(width = 640, height = 360): Uint8Array {
  const bytes = new Uint8Array(24);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
  bytes.set([0, 0, 0, 13, 73, 72, 68, 82], 8);
  new DataView(bytes.buffer).setUint32(16, width, false);
  new DataView(bytes.buffer).setUint32(20, height, false);
  return bytes;
}

function openAiChatCompletionResponse(text: string): Response {
  return new Response(
    JSON.stringify({
      id: "chatcmpl_ocr_test",
      object: "chat.completion",
      created: 1700000000,
      model: "gpt-4o-mini",
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: text },
          finish_reason: "stop",
        },
      ],
      usage: { prompt_tokens: 120, completion_tokens: 18, total_tokens: 138 },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

describe("G6 async image OCR extraction, FTS projection, and isolation", () => {
  test("gracefully skips OCR without error when workspace vision/OCR is unconfigured", async () => {
    const harness = await createTestApp({ prefix: "inkade-ocr-unconfigured-", inMemory: true });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();

    const doc = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Pure Image Note",
      contentMarkdown: "Initial body",
    });

    const bytes = pngBytes(800, 600);
    const uploaded = await services.attachment.uploadAttachment(owner, {
      bindTarget: { entityType: "document", entityId: doc.id, role: "inline" },
      filename: "diagram.png",
      mimeType: "image/png",
      bytes,
    });
    await services.blobProcessors.drainPendingJobs();

    // Direct registry run also skips OCR cleanly and keeps only image metadata.
    const result = await services.blobProcessors.processBlob({
      workspaceId: owner.workspaceId,
      blobId: uploaded.attachment.id,
      mimeType: "image/png",
      bytes,
      principal: owner,
    });
    expect(result.status).toBe("ready");
    expect(result.errorCode).toBeNull();
    expect(result.derivatives.map((d) => d.kind)).toEqual(["metadata"]);
    expect(JSON.parse(result.derivatives[0]!.payloadJson)).toMatchObject({
      format: "png",
      width: 800,
      height: 600,
    });

    const fetched = await services.attachment.getAttachment(owner, uploaded.attachment.id);
    expect(fetched.extractionStatus).toBe("none");
    expect(fetched.extractedText).toBeNull();

    const ftsCount =
      kernel.sqlite
        .query<{ count: number }, [string]>(
          "SELECT COUNT(*) AS count FROM search_fts WHERE entity_key LIKE ?",
        )
        .get(`att:${uploaded.attachment.id}:%`)?.count ?? 0;
    expect(ftsCount).toBe(0);

    // Partial/enabled-without-apiKey config also skips cleanly without throwing.
    await kernel.workspaceAuth.upsertAiSettings(DEFAULT_WORKSPACE_ID, {
      enabled: true,
      provider: "openai",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4o-mini",
      clearApiKey: true,
    });
    const partialResult = await services.blobProcessors.processBlob({
      workspaceId: owner.workspaceId,
      blobId: uploaded.attachment.id,
      mimeType: "image/png",
      bytes,
      principal: owner,
    });
    expect(partialResult.status).toBe("ready");
    expect(partialResult.derivatives.map((d) => d.kind)).toEqual(["metadata"]);

    const docAfter = await services.document.getDocument(owner, doc.id);
    expect(docAfter.contentMarkdown).toBe("Initial body");
  });

  test("asynchronously extracts terminal error code via workspace AI vision, persists blob_derivatives, indexes FTS, and preserves clean Markdown", async () => {
    const harness = await startTestServer({ prefix: "inkade-ocr-e2e-" });
    const { baseUrl, instance } = harness;
    const { kernel, services } = instance;
    const ownerPrincipal = makeOwnerPrincipal();
    const sdk = createInkadeClient({ baseUrl });

    const observedRequests: Array<{
      readonly url: string;
      readonly auth: string | null;
      readonly bodyText: string;
    }> = [];

    services.blobProcessors.setTestTransport({
      allowLocalForTest: true,
      resolveDns: () => Promise.resolve(["93.184.216.34"]),
      fetchFn: async (input, init) => {
        const url = typeof input === "string" ? input : input.toString();
        const headers = new Headers(init?.headers);
        const bodyText =
          typeof init?.body === "string"
            ? init.body
            : init?.body
              ? await new Response(init.body).text()
              : "";
        observedRequests.push({
          url,
          auth: headers.get("authorization"),
          bodyText,
        });
        if (bodyText.includes("EMPTY_CANVAS_IMAGE")) {
          return openAiChatCompletionResponse("[[NO_VISIBLE_TEXT]]");
        }
        return openAiChatCompletionResponse("ERR_SHARD_EPOCH_9042\nGateway timeout at replica sync");
      },
    });

    await kernel.workspaceAuth.upsertAiSettings(DEFAULT_WORKSPACE_ID, {
      enabled: true,
      provider: "openai",
      baseUrl: "https://vision.example.com/v1",
      model: "gpt-4o-mini",
      apiKey: "sk-vision-ocr-secret-1234",
    });

    // Flow A: Upload image bound directly to a document (simulating paste into editor).
    const docA = await sdk.documents.create({
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      kind: "article",
      title: "Production Incident Screenshot",
      contentMarkdown: "# Incident\n\nSee screenshot below.",
    });

    const syncBefore =
      kernel.sqlite
        .query<{ count: number }, []>("SELECT COUNT(*) AS count FROM sync_changelog")
        .get()?.count ?? 0;

    const uploadedBound = await sdk.attachments.upload({
      documentId: docA.id,
      filename: "terminal-error.png",
      mimeType: "image/png",
      data: pngBytes(1024, 768),
    });
    expect(uploadedBound.attachment.id).toMatch(/^att_/);

    await services.blobProcessors.drainPendingJobs();

    expect(observedRequests.length).toBeGreaterThanOrEqual(1);
    expect(observedRequests[0]?.url).toBe("https://vision.example.com/v1/chat/completions");
    expect(observedRequests[0]?.auth).toBe("Bearer sk-vision-ocr-secret-1234");
    expect(observedRequests[0]?.bodyText).toContain("data:image/png;base64,");

    const hydratedA = await sdk.attachments.get(uploadedBound.attachment.id);
    expect(hydratedA.extractionStatus).toBe("ready");
    expect(hydratedA.extractedText).toBe("ERR_SHARD_EPOCH_9042\nGateway timeout at replica sync");

    const derivativeRow = await kernel.blob.getBlobDerivative(
      DEFAULT_WORKSPACE_ID,
      uploadedBound.attachment.id,
      "extracted_text",
    );
    expect(derivativeRow).not.toBeNull();
    expect(JSON.parse(derivativeRow!.payloadJson!)).toBe(
      "ERR_SHARD_EPOCH_9042\nGateway timeout at replica sync",
    );

    // Search hits docA while docA Markdown stays clean.
    const hitsA = await sdk.search.query({ q: "ERR_SHARD_EPOCH_9042", limit: 10 });
    expect(hitsA.hits.some((hit) => hit.documentId === docA.id)).toBe(true);
    const docAAfter = await sdk.documents.get(docA.id);
    expect(docAAfter.contentMarkdown).toBe("# Incident\n\nSee screenshot below.");

    // Local-only derivative writes must never append sync_changelog rows (except upload + bind above).
    const syncAfterBound =
      kernel.sqlite
        .query<{ count: number }, []>("SELECT COUNT(*) AS count FROM sync_changelog")
        .get()?.count ?? 0;
    const syncDeltaFromOcr = await services.blobProcessors.processBlob({
      workspaceId: DEFAULT_WORKSPACE_ID,
      blobId: uploadedBound.attachment.id,
      mimeType: "image/png",
      bytes: pngBytes(1024, 768),
      principal: ownerPrincipal,
    });
    expect(syncDeltaFromOcr.status).toBe("ready");
    const syncAfterReprocess =
      kernel.sqlite
        .query<{ count: number }, []>("SELECT COUNT(*) AS count FROM sync_changelog")
        .get()?.count ?? 0;
    expect(syncAfterReprocess).toBe(syncAfterBound);
    expect(syncAfterBound).toBeGreaterThan(syncBefore);

    // Flow B: Upload unbound image first, finish async OCR, then embed image ref into a new document.
    const uploadedUnbound = await sdk.attachments.upload({
      filename: "whiteboard-notes.png",
      mimeType: "image/png",
      data: pngBytes(512, 512),
    });
    await services.blobProcessors.drainPendingJobs();

    const docB = await sdk.documents.create({
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      kind: "article",
      title: "Whiteboard Followup",
      contentMarkdown: `![whiteboard](/api/v1/attachments/${uploadedUnbound.attachment.id}/download)`,
    });
    await services.blobProcessors.drainPendingJobs();

    const hitsB = await sdk.search.query({ q: "ERR_SHARD_EPOCH_9042", limit: 10 });
    expect(hitsB.hits.some((hit) => hit.documentId === docB.id)).toBe(true);
    const docBAfter = await sdk.documents.get(docB.id);
    expect(docBAfter.contentMarkdown).toBe(
      `![whiteboard](/api/v1/attachments/${uploadedUnbound.attachment.id}/download)`,
    );

    // Flow C: Model returning no-visible-text sentinel writes no extracted_text and no FTS entry.
    services.blobProcessors.setTestTransport({
      allowLocalForTest: true,
      resolveDns: () => Promise.resolve(["93.184.216.34"]),
      fetchFn: () => Promise.resolve(openAiChatCompletionResponse("[[NO_VISIBLE_TEXT]]")),
    });
    const blankImage = await sdk.attachments.upload({
      documentId: docB.id,
      filename: "blank-canvas.png",
      mimeType: "image/png",
      data: pngBytes(32, 32),
    });
    await services.blobProcessors.drainPendingJobs();
    const blankHydrated = await sdk.attachments.get(blankImage.attachment.id);
    expect(blankHydrated.extractionStatus).toBe("none");
    expect(blankHydrated.extractedText).toBeNull();
    const blankDeriv = await kernel.blob.getBlobDerivative(
      DEFAULT_WORKSPACE_ID,
      blankImage.attachment.id,
      "extracted_text",
    );
    expect(blankDeriv).toBeNull();
    const blankMeta = await kernel.blob.getBlobDerivative(
      DEFAULT_WORKSPACE_ID,
      blankImage.attachment.id,
      "metadata",
    );
    expect(blankMeta).not.toBeNull();

    const emptyRes = await createImageProcessor({
      ocrExtract: () => "   \n  ",
    }).process({
      workspaceId: DEFAULT_WORKSPACE_ID,
      blobId: uploadedBound.attachment.id,
      mimeType: "image/png",
      bytes: pngBytes(32, 32),
    });
    expect(emptyRes.derivatives.map((d) => d.kind)).toEqual(["metadata"]);
    expect(emptyRes.indexText).toBeUndefined();

    // Flow D: Anthropic provider + Ollama without API key both route cleanly via AI SDK vision parts.
    const anthropicUrls: string[] = [];
    await kernel.workspaceAuth.upsertAiSettings(DEFAULT_WORKSPACE_ID, {
      enabled: true,
      provider: "anthropic",
      baseUrl: "https://api.anthropic.com/v1",
      model: "claude-sonnet-4-5",
      apiKey: "sk-ant-test-key-1234",
    });
    services.blobProcessors.setTestTransport({
      allowLocalForTest: true,
      resolveDns: () => Promise.resolve(["93.184.216.34"]),
      fetchFn: (input) => {
        anthropicUrls.push(typeof input === "string" ? input : input.toString());
        return Promise.resolve(
          new Response(
            JSON.stringify({
              id: "msg_ocr_1",
              type: "message",
              role: "assistant",
              model: "claude-sonnet-4-5",
              content: [{ type: "text", text: "ANTHROPIC_OCR_NEEDLE_77" }],
              stop_reason: "end_turn",
              usage: { input_tokens: 50, output_tokens: 10 },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      },
    });
    const antRes = await services.blobProcessors.processBlob({
      workspaceId: DEFAULT_WORKSPACE_ID,
      blobId: blankImage.attachment.id,
      mimeType: "image/png",
      bytes: pngBytes(64, 64),
      principal: ownerPrincipal,
    });
    expect(antRes.status).toBe("ready");
    expect(anthropicUrls[0]).toContain("/messages");
    const antHits = await sdk.search.query({ q: "ANTHROPIC_OCR_NEEDLE_77" });
    expect(antHits.hits.some((h) => h.documentId === docB.id)).toBe(true);
  });

  test("bindToEntity indexes pre-OCR'd image, explicit extractedText is not overwritten, and deleted blobs do not emit ghost derivatives", async () => {
    const harness = await createTestApp({ prefix: "inkade-ocr-races-", inMemory: true });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();

    await kernel.workspaceAuth.upsertAiSettings(DEFAULT_WORKSPACE_ID, {
      enabled: true,
      provider: "ollama",
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "qwen2.5vl",
      clearApiKey: true,
    });

    let releaseOcr!: () => void;
    const ocrGate = new Promise<void>((resolve) => {
      releaseOcr = resolve;
    });
    let ocrStarted!: () => void;
    const ocrStartedPromise = new Promise<void>((resolve) => {
      ocrStarted = resolve;
    });

    services.blobProcessors.setTestTransport({
      allowLocalForTest: true,
      resolveDns: () => Promise.resolve(["127.0.0.1"]),
      fetchFn: async () => {
        ocrStarted();
        await ocrGate;
        return openAiChatCompletionResponse("LATE_OCR_SHOULD_SKIP");
      },
    });

    // 1. Deleted before async OCR commits -> zero ghost derivatives or FTS entries.
    const docTarget = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Race Target",
      contentMarkdown: "body",
    });
    const doomedUpload = await services.attachment.uploadAttachment(owner, {
      bindTarget: { entityType: "document", entityId: docTarget.id, role: "inline" },
      filename: "doomed.png",
      mimeType: "image/png",
      bytes: pngBytes(100, 100),
    });
    await ocrStartedPromise;
    await services.attachment.deleteAttachment(owner, doomedUpload.attachment.id);
    releaseOcr();
    await services.blobProcessors.drainPendingJobs();

    expect(
      await kernel.blob.getBlobDerivative(
        DEFAULT_WORKSPACE_ID,
        doomedUpload.attachment.id,
        "extracted_text",
      ),
    ).toBeNull();
    expect(await services.search.search(owner, { q: "LATE_OCR_SHOULD_SKIP" })).toEqual([]);

    // 2. Ready OCR on unbound image -> bindToEntity immediately indexes it into FTS; explicit extractedText skips OCR.
    services.blobProcessors.setTestTransport({
      allowLocalForTest: true,
      resolveDns: () => Promise.resolve(["127.0.0.1"]),
      fetchFn: () => Promise.resolve(openAiChatCompletionResponse("BOUND_AFTER_OCR_88")),
    });
    const unbound = await services.attachment.uploadAttachment(owner, {
      filename: "later-bound.png",
      mimeType: "image/png",
      bytes: pngBytes(120, 80),
    });
    await services.blobProcessors.drainPendingJobs();
    expect(await services.search.search(owner, { q: "BOUND_AFTER_OCR_88" })).toEqual([]);

    await services.attachment.bindToEntity(owner, unbound.attachment.id, {
      entityType: "document",
      entityId: docTarget.id,
      role: "inline",
    });
    const hitsBound = await services.search.search(owner, { q: "BOUND_AFTER_OCR_88" });
    expect(hitsBound.some((h) => h.documentId === docTarget.id)).toBe(true);

    // Clearing via blank extract-text removes FTS entries.
    await services.attachment.setAttachmentExtractedText(owner, unbound.attachment.id, "   ");
    expect(await services.search.search(owner, { q: "BOUND_AFTER_OCR_88" })).toEqual([]);

    let ocrCalledForExplicit = false;
    services.blobProcessors.setTestTransport({
      allowLocalForTest: true,
      resolveDns: () => Promise.resolve(["127.0.0.1"]),
      fetchFn: () => {
        ocrCalledForExplicit = true;
        return Promise.resolve(openAiChatCompletionResponse("OVERWRITE_ATTEMPT"));
      },
    });
    const explicitUpload = await services.attachment.uploadAttachment(owner, {
      bindTarget: { entityType: "document", entityId: docTarget.id, role: "inline" },
      filename: "explicit.png",
      mimeType: "image/png",
      bytes: pngBytes(100, 100),
      extractedText: "EXPLICIT_USER_OCR_TEXT",
    });
    await services.blobProcessors.drainPendingJobs();
    expect(ocrCalledForExplicit).toBe(false);
    expect(
      (await services.attachment.getAttachment(owner, explicitUpload.attachment.id)).extractedText,
    ).toBe("EXPLICIT_USER_OCR_TEXT");
    expect(
      (await services.search.search(owner, { q: "EXPLICIT_USER_OCR_TEXT" })).some(
        (h) => h.documentId === docTarget.id,
      ),
    ).toBe(true);
  });

  test("enforces 6-mouth scope isolation on OCR-indexed documents and blocks comment inline_ref FTS escalation", async () => {
    const harness = await startTestServer({ prefix: "inkade-ocr-scope-" });
    const { baseUrl, instance } = harness;
    const { kernel, services } = instance;
    const owner = makeOwnerPrincipal();
    const adminSdk = createInkadeClient({ baseUrl });

    const codeByBlob = new Map<string, string>();
    const registry = new DefaultBlobProcessorRegistry({
      kernel,
      commandPipeline: services.commandPipeline,
      imageOcrHook: (ctx) => codeByBlob.get(ctx.blobId) ?? "DEFAULT_OCR_TEXT",
    });

    const uploadWithOcr = async (
      filename: string,
      ocrText: string,
      bindTarget?: { readonly entityType: "document"; readonly entityId: DocumentId; readonly role: "inline" },
    ) => {
      const bytes = pngBytes(400, 300);
      const uploaded = await services.attachment.uploadAttachment(owner, {
        filename,
        mimeType: "image/png",
        bytes,
        ...(bindTarget ? { bindTarget } : {}),
      });
      codeByBlob.set(uploaded.attachment.id, ocrText);
      const processed = await registry.processBlob({
        workspaceId: owner.workspaceId,
        blobId: uploaded.attachment.id,
        mimeType: "image/png",
        bytes,
        principal: owner,
      });
      expect(processed.status).toBe("ready");
      return uploaded.attachment.id;
    };

    const docPublic = await adminSdk.documents.create({
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      kind: "article",
      title: "Public Research Screenshot Doc",
      contentMarkdown: "Clean public body",
      tags: ["public"],
    });
    const docSecretTag = await adminSdk.documents.create({
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      kind: "article",
      title: "Confidential Tagged Screenshot Doc",
      contentMarkdown: "Clean confidential body",
      tags: ["confidential"],
    });
    const docInbox = await adminSdk.documents.create({
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.inbox),
      kind: "article",
      title: "Inbox Private Screenshot Doc",
      contentMarkdown: "Clean inbox body",
    });
    const docUntrusted = await adminSdk.documents.create({
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      kind: "clip",
      title: "External Clip Screenshot Doc",
      contentMarkdown: "Clean external body",
      tags: ["public"],
      sourceUrl: "https://external.example.com/post",
    });

    await uploadWithOcr("public.png", "OCR_PUBLIC_NEEDLE_11", {
      entityType: "document",
      entityId: docPublic.id,
      role: "inline",
    });
    await uploadWithOcr("secret-tag.png", "OCR_SECRET_TAG_NEEDLE_22", {
      entityType: "document",
      entityId: docSecretTag.id,
      role: "inline",
    });
    await uploadWithOcr("inbox.png", "OCR_INBOX_NEEDLE_33", {
      entityType: "document",
      entityId: docInbox.id,
      role: "inline",
    });
    await uploadWithOcr("external.png", "OCR_UNTRUSTED_NEEDLE_44", {
      entityType: "document",
      entityId: docUntrusted.id,
      role: "inline",
    });

    // Comment inline_ref on docPublic must NEVER elevate parent document FTS.
    const commentAttachmentId = await uploadWithOcr("comment-shot.png", "OCR_COMMENT_ONLY_NEEDLE_55");
    await adminSdk.comments.create({
      targetType: "document",
      targetId: docPublic.id,
      anchorKind: "entity",
      bodyMarkdown: `Review screenshot ![cmt](/api/v1/attachments/${commentAttachmentId}/download)`,
    });
    // Re-run OCR after comment inline_ref exists AND re-save docPublic AND invoke POST extract-text.
    await registry.processBlob({
      workspaceId: owner.workspaceId,
      blobId: commentAttachmentId,
      mimeType: "image/png",
      bytes: pngBytes(400, 300),
      principal: owner,
    });
    await adminSdk.documents.update(docPublic.id, {
      contentMarkdown: "Clean public body updated",
    });
    await services.blobProcessors.drainPendingJobs();

    expect((await adminSdk.search.query({ q: "OCR_COMMENT_ONLY_NEEDLE_55", limit: 10 })).hits).toEqual([]);
    await adminSdk.attachments.setExtractedText(commentAttachmentId, "MANUAL_COMMENT_NEEDLE_66");
    expect((await adminSdk.search.query({ q: "MANUAL_COMMENT_NEEDLE_66", limit: 10 })).hits).toEqual([]);

    // 1. Space isolation: research-only token cannot see inbox OCR hits.
    const researchToken = await adminSdk.tokens.create({
      name: "ocr-research-reader",
      scope: {
        permission: "read",
        spaceIds: [asSpaceId(DEFAULT_SPACE_IDS.research)],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const researchSdk = createInkadeClient({ baseUrl, token: researchToken.rawToken });
    expect((await researchSdk.search.query({ q: "OCR_PUBLIC_NEEDLE_11" })).hits.map((h) => h.documentId)).toContain(docPublic.id);
    expect((await researchSdk.search.query({ q: "OCR_INBOX_NEEDLE_33" })).hits).toEqual([]);

    // 2. Tag allowlist isolation: tagAllowlist=["public"] hides docSecretTag in same space.
    const publicTagToken = await adminSdk.tokens.create({
      name: "ocr-public-tag-reader",
      scope: {
        permission: "read",
        spaceIds: [asSpaceId(DEFAULT_SPACE_IDS.research)],
        tagAllowlist: ["public"],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const publicTagSdk = createInkadeClient({ baseUrl, token: publicTagToken.rawToken });
    expect((await publicTagSdk.search.query({ q: "OCR_PUBLIC_NEEDLE_11" })).hits.map((h) => h.documentId)).toContain(docPublic.id);
    expect((await publicTagSdk.search.query({ q: "OCR_SECRET_TAG_NEEDLE_22" })).hits).toEqual([]);

    // 3. EntityType isolation: task-only token cannot see document OCR hits.
    const taskOnlyPrincipal = makeScopedPrincipal({
      permission: "read",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      allowedEntityTypes: ["task"],
    });
    expect(await services.search.search(taskOnlyPrincipal, { q: "OCR_PUBLIC_NEEDLE_11" })).toEqual([]);

    // 4. TrustTier isolation: owner_authored-only token cannot see external_clip OCR hits.
    const trustedOnlyPrincipal = makeScopedPrincipal({
      permission: "read",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      allowedTrustTiers: ["owner_authored"],
    });
    expect((await services.search.search(trustedOnlyPrincipal, { q: "OCR_PUBLIC_NEEDLE_11" })).map((h) => h.documentId)).toContain(docPublic.id);
    expect(await services.search.search(trustedOnlyPrincipal, { q: "OCR_UNTRUSTED_NEEDLE_44" })).toEqual([]);
  });

  test("executes OCR strictly outside kernel.withTx, never blocks concurrent writes, and maps failures to redacted closed error codes", async () => {
    const harness = await createTestApp({ prefix: "inkade-ocr-lock-redaction-", inMemory: true });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const bytes = pngBytes(300, 200);

    const doc = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "Host Doc",
      contentMarkdown: "Initial content",
    });

    const uploaded = await services.attachment.uploadAttachment(owner, {
      bindTarget: { entityType: "document", entityId: doc.id, role: "inline" },
      filename: "failing.png",
      mimeType: "image/png",
      bytes,
    });

    // 1. Inside kernel.withTx must throw INTERNAL_ERROR immediately.
    let txGuardError: unknown;
    try {
      await kernel.withTx(() =>
        services.blobProcessors.processBlob({
          workspaceId: owner.workspaceId,
          blobId: uploaded.attachment.id,
          mimeType: "image/png",
          bytes,
          principal: owner,
        }),
      );
    } catch (error) {
      txGuardError = error;
    }
    expect(txGuardError).toBeInstanceOf(Error);
    expect((txGuardError as Error).message).toMatch(/outside kernel\.withTx/i);

    // 2. Upstream failure with path + stack + API key is redacted into closed EXTRACTION_FAILED.
    const leakedSecret = "sk-top-secret-leak-99999";
    const leakedPath = "/private/tmp/internal-ocr-key.pem";
    await kernel.workspaceAuth.upsertAiSettings(DEFAULT_WORKSPACE_ID, {
      enabled: true,
      provider: "openai",
      baseUrl: "https://vision.fail.example.com/v1",
      model: "gpt-4o-mini",
      apiKey: leakedSecret,
    });

    let releaseSlow!: () => void;
    const slowGate = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });
    let observedInTx: boolean | null = null;
    services.blobProcessors.setTestTransport({
      allowLocalForTest: true,
      resolveDns: () => Promise.resolve(["93.184.216.34"]),
      fetchFn: async () => {
        observedInTx = kernel.tx.isInTransaction();
        await slowGate;
        return new Response(
          JSON.stringify({
            error: {
              message: `Upstream failed at ${leakedPath} with key ${leakedSecret}`,
            },
          }),
          { status: 500, headers: { "content-type": "application/json" } },
        );
      },
    });

    const processingPromise = services.blobProcessors.processBlob({
      workspaceId: owner.workspaceId,
      blobId: uploaded.attachment.id,
      mimeType: "image/png",
      bytes,
      principal: owner,
    });

    // Concurrent document write must finish immediately without waiting for slow OCR.
    const writeStarted = Date.now();
    const concurrentDoc = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "Unblocked Document",
      contentMarkdown: "Saved while OCR is slow",
    });
    expect(Date.now() - writeStarted).toBeLessThan(1_500);
    expect(concurrentDoc.id).toBeTruthy();

    releaseSlow();
    const failedResult = await processingPromise;
    expect(observedInTx as boolean | null).toBe(false);
    expect(failedResult.status).toBe("failed");
    expect(failedResult.errorCode).toBe("EXTRACTION_FAILED");

    const serialized = JSON.stringify(failedResult);
    expect(serialized).not.toContain(leakedSecret);
    expect(serialized).not.toContain(leakedPath);

    const fetchedFailed = await services.attachment.getAttachment(owner, uploaded.attachment.id);
    expect(fetchedFailed.extractionStatus).toBe("failed");
    expect(fetchedFailed.extractedText).toBeNull();

    const derivatives = await kernel.blob.listBlobDerivatives(
      owner.workspaceId,
      uploaded.attachment.id,
    );
    expect(JSON.stringify(derivatives)).not.toContain(leakedSecret);
    expect(JSON.stringify(derivatives)).not.toContain(leakedPath);

    // 3. Timeout maps to EXTRACTION_TIMEOUT.
    services.blobProcessors.setTestTransport({
      allowLocalForTest: true,
      resolveDns: () => Promise.resolve(["93.184.216.34"]),
      fetchFn: (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => reject(new DOMException("Aborted", "AbortError")),
            { once: true },
          );
        }),
    });
    const timeoutResult = await services.blobProcessors.processBlob({
      workspaceId: owner.workspaceId,
      blobId: uploaded.attachment.id,
      mimeType: "image/png",
      bytes,
      principal: owner,
      timeoutMs: 25,
    });
    expect(timeoutResult.status).toBe("failed");
    expect(timeoutResult.errorCode).toBe("EXTRACTION_TIMEOUT");

    // 4. SSRF blocked metadata IP maps to closed EXTRACTION_FAILED without issuing fetch.
    let ssrfFetchCalled = false;
    await kernel.workspaceAuth.upsertAiSettings(DEFAULT_WORKSPACE_ID, {
      enabled: true,
      provider: "custom",
      baseUrl: "http://169.254.169.254/latest/meta-data",
      model: "vision-model",
      apiKey: leakedSecret,
    });
    services.blobProcessors.setTestTransport({
      allowLocalForTest: false,
      resolveDns: () => Promise.resolve(["169.254.169.254"]),
      fetchFn: () => {
        ssrfFetchCalled = true;
        return Promise.resolve(openAiChatCompletionResponse("SHOULD_NOT_REACH"));
      },
    });
    const ssrfResult = await services.blobProcessors.processBlob({
      workspaceId: owner.workspaceId,
      blobId: uploaded.attachment.id,
      mimeType: "image/png",
      bytes,
      principal: owner,
    });
    expect(ssrfFetchCalled).toBe(false);
    expect(ssrfResult.status).toBe("failed");
    expect(ssrfResult.errorCode).toBe("EXTRACTION_FAILED");

    // 5. Byte limit exceeded maps cleanly to EXTRACTION_LIMIT_EXCEEDED.
    const cappedProcessor = createImageProcessor({
      ocrExtract: () => "IGNORED",
      maxOcrBytes: 16,
    });
    let capError: unknown;
    try {
      await cappedProcessor.process({
        workspaceId: String(DEFAULT_WORKSPACE_ID),
        blobId: uploaded.attachment.id,
        mimeType: "image/png",
        bytes,
      });
    } catch (error) {
      capError = error;
    }
    expect(capError).toBeInstanceOf(Error);
    expect((capError as Error).message).toContain("EXTRACTION_LIMIT_EXCEEDED");
  });

  test("covers OCR config guards, timeout/abort classification, custom hooks, and scheduler deferral edge cases", async () => {
    const harness = await createTestApp({ prefix: "inkade-ocr-edges-", inMemory: true });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const bytes = pngBytes(40, 40);

    // isWorkspaceImageOcrConfigured: missing baseUrl or missing model independently fail closed.
    expect(isWorkspaceImageOcrConfigured({ enabled: false, provider: "openai", baseUrl: "https://x", model: "m", apiKey: "k" })).toBe(false);
    expect(isWorkspaceImageOcrConfigured({ enabled: true, provider: "openai", baseUrl: "   ", model: "m", apiKey: "k" })).toBe(false);
    expect(isWorkspaceImageOcrConfigured({ enabled: true, provider: "openai", baseUrl: "https://x", model: "   ", apiKey: "k" })).toBe(false);
    expect(isWorkspaceImageOcrConfigured({ enabled: true, provider: "openai", baseUrl: "https://x", model: "m", apiKey: "   " })).toBe(false);
    expect(isWorkspaceImageOcrConfigured({ enabled: true, provider: "ollama", baseUrl: "http://127.0.0.1:11434/v1", model: "qwen", apiKey: "" })).toBe(true);

    // Custom hook: TimeoutError, non-abort error with aborted signal, and plain unexpected error.
    const makeHookExtractor = (hook: () => Promise<string | null>) =>
      createWorkspaceImageOcrExtractor({
        kernel,
        transport: {
          allowLocalForTest: false,
          resolveDns: () => Promise.resolve(["93.184.216.34"]),
          fetchFn: () => Promise.reject(new Error("unused")),
        },
        hook,
      });

    const baseCtx = {
      workspaceId: String(owner.workspaceId),
      blobId: "att_ocr_edge",
      mimeType: "image/png",
      bytes,
    };
    const dims = { format: "png" as const, width: 40, height: 40 };

    const expectOcrError = async (
      result: Promise<string | null | undefined> | string | null | undefined,
      code: string,
    ): Promise<void> => {
      let caught: unknown;
      try {
        await Promise.resolve(result);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(Error);
      expect((caught as Error).message).toContain(code);
    };

    await expectOcrError(
      makeHookExtractor(() => Promise.reject(new DOMException("Timed out", "TimeoutError")))(baseCtx, dims),
      "EXTRACTION_TIMEOUT",
    );

    const aborted = new AbortController();
    aborted.abort();
    await expectOcrError(
      makeHookExtractor(() => Promise.reject(new Error("post-abort")))({ ...baseCtx, signal: aborted.signal }, dims),
      "EXTRACTION_TIMEOUT",
    );

    await expectOcrError(
      makeHookExtractor(() => Promise.reject(new Error("hook boom")))(baseCtx, dims),
      "EXTRACTION_FAILED",
    );

    // Vision call: generic error while signal is already aborted maps to EXTRACTION_TIMEOUT.
    const lateAbort = new AbortController();
    const visionExtractor = createWorkspaceImageOcrExtractor({
      kernel,
      transport: {
        allowLocalForTest: true,
        resolveDns: () => Promise.resolve(["93.184.216.34"]),
        fetchFn: () => {
          lateAbort.abort();
          return Promise.reject(new Error("socket closed after abort"));
        },
      },
    });
    await expectOcrError(
      visionExtractor(
        {
          ...baseCtx,
          signal: lateAbort.signal,
          imageOcrSettings: {
            enabled: true,
            provider: "openai",
            baseUrl: "https://vision.example.com/v1",
            model: "gpt-4o-mini",
            apiKey: "sk-edge",
          },
        },
        dims,
      ),
      "EXTRACTION_TIMEOUT",
    );

    // scheduleAttachmentImageOcrIfConfigured guards & loadBytes live/deleted/missing checks.
    const doc = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Scheduler Edges",
      contentMarkdown: "body",
    });
    const uploaded = await services.attachment.uploadAttachment(owner, {
      bindTarget: { entityType: "document", entityId: doc.id, role: "inline" },
      filename: "edge.png",
      mimeType: "image/png",
      bytes,
    });

    const scheduled: Array<Parameters<AttachmentImageOcrSchedulerTarget["scheduleImageOcr"]>[0]> = [];
    const customTarget: AttachmentImageOcrSchedulerTarget = {
      hasCustomImageOcrHook: () => true,
      scheduleImageOcr: (input) => scheduled.push(input),
    };
    const blobStore = createLocalBlobObjectStore(`${harness.dataDir}/attachments`);
    let getBytesCalls = 0;
    const getBytes = (storageKey: string, maxBytes: number) => {
      getBytesCalls += 1;
      return blobStore.getBytes(storageKey, maxBytes);
    };

    // No blobProcessors target -> no-op.
    await scheduleAttachmentImageOcrIfConfigured({
      kernel,
      blobProcessors: undefined,
      getBytes,
      principal: owner,
      attachment: uploaded.attachment,
    });
    // Non-image MIME -> no-op.
    await scheduleAttachmentImageOcrIfConfigured({
      kernel,
      blobProcessors: customTarget,
      getBytes,
      principal: owner,
      attachment: { ...uploaded.attachment, mimeType: "application/pdf" },
    });
    // Ready with non-empty text -> skipped.
    await scheduleAttachmentImageOcrIfConfigured({
      kernel,
      blobProcessors: customTarget,
      getBytes,
      principal: owner,
      attachment: {
        ...uploaded.attachment,
        extractionStatus: "ready",
        extractedText: JSON.stringify("already extracted"),
      },
    });
    expect(scheduled).toHaveLength(0);

    // Ready with blank text -> still scheduled; None with text -> still scheduled; custom hook omits imageOcrSettings.
    await scheduleAttachmentImageOcrIfConfigured({
      kernel,
      blobProcessors: customTarget,
      getBytes,
      principal: owner,
      attachment: {
        ...uploaded.attachment,
        extractionStatus: "ready",
        extractedText: JSON.stringify("   "),
      },
    });
    await scheduleAttachmentImageOcrIfConfigured({
      kernel,
      blobProcessors: customTarget,
      getBytes,
      principal: owner,
      attachment: {
        ...uploaded.attachment,
        extractionStatus: "none",
        extractedText: JSON.stringify("stale"),
      },
    });
    expect(scheduled).toHaveLength(2);
    expect("imageOcrSettings" in scheduled[0]!).toBe(false);

    // loadBytes reads through the blob object store while live, then returns null once deleted.
    expect(await scheduled[0]!.loadBytes()).toEqual(bytes);
    expect(getBytesCalls).toBeGreaterThan(0);
    await services.attachment.deleteAttachment(owner, uploaded.attachment.id);
    expect(await scheduled[0]!.loadBytes()).toBeNull();

    // Without custom hook and configured settings, passes imageOcrSettings into scheduleImageOcr.
    await kernel.workspaceAuth.upsertAiSettings(DEFAULT_WORKSPACE_ID, {
      enabled: true,
      provider: "ollama",
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "qwen2.5vl",
      clearApiKey: true,
    });
    const configuredTarget: AttachmentImageOcrSchedulerTarget = {
      hasCustomImageOcrHook: () => false,
      scheduleImageOcr: (input) => scheduled.push(input),
    };
    await scheduleAttachmentImageOcrIfConfigured({
      kernel,
      blobProcessors: configuredTarget,
      getBytes,
      principal: owner,
      attachment: { ...uploaded.attachment, extractionStatus: "none", extractedText: null },
    });
    expect(scheduled).toHaveLength(3);
    expect(scheduled[2]!.imageOcrSettings?.provider).toBe("ollama");
  });
});
