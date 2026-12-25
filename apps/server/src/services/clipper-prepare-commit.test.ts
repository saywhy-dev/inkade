import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { asDocumentId, asSpaceId, InkadeError, type CreateDocumentInput } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import {
  createExecutionContext,
  type ExecutionContext,
} from "../application/execution-context.ts";
import { createPostCommitQueue } from "../application/post-commit.ts";
import {
  connectMcpClient,
  createTestApp,
  expectInkadeError,
  makeOwnerPrincipal,
  registerAutoCleanup,
  startTestServer,
  type TestAppHarness,
} from "../test/harness.ts";
import type { Principal } from "../types.ts";
import { ClipperService } from "./clipper-service.ts";
import type { DocumentService } from "./document-service.ts";

registerAutoCleanup();

const ARTICLE_URL = "https://clip-split.example/post";
const IMAGE_URL = "https://clip-split.example/hero.png";
const COVER_URL = "https://clip-split.example/cover.png";
const PNG_BYTES = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);

const CLIP_INPUT = {
  url: ARTICLE_URL,
  spaceId: DEFAULT_SPACE_IDS.research,
  mirrorImages: true,
  saveHtmlSnapshot: true,
} as const;

function countBlobFiles(attachmentsRoot: string): number {
  if (!existsSync(attachmentsRoot)) return 0;
  return readdirSync(attachmentsRoot, { withFileTypes: true, recursive: true }).filter((entry) =>
    entry.isFile(),
  ).length;
}

/** A clip app whose only remote content is one page carrying a cover meta plus one body image. */
async function createClipHarness(prefix: string): Promise<TestAppHarness> {
  return createTestApp({
    prefix,
    inMemory: true,
    clipperResolveDns: () => Promise.resolve(["93.184.216.34"]),
    clipperFetch: (input: string | URL | Request) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === ARTICLE_URL) {
        return Promise.resolve(
          new Response(
            `<!doctype html><html><head><title>Split Clip</title><meta property="og:image" content="${COVER_URL}" /></head><body><p>Body paragraph long enough to skip the Tier-2 fallback entirely.</p><img src="${IMAGE_URL}" alt="hero" /></body></html>`,
            { status: 200, headers: { "content-type": "text/html; charset=utf-8" } },
          ),
        );
      }
      if (url === IMAGE_URL) {
        return Promise.resolve(
          new Response(PNG_BYTES, { status: 200, headers: { "content-type": "image/png" } }),
        );
      }
      return Promise.resolve(new Response("Not Found", { status: 404 }));
    },
  });
}

describe("clipper ingest prepare/commit split", () => {
  test("prepareClipIngest does zero DB and zero disk writes; commitClipIngest stages uploads outside tx and lands the document, snapshot and mirrored image", async () => {
    const harness = await createClipHarness("inkade-clip-split-");
    const owner = makeOwnerPrincipal();
    const services = harness.instance.services;
    const attachmentsRoot = join(harness.dataDir, "attachments");
    const documentsBefore = (await services.document.listDocuments(owner)).length;
    const uploadTxStates: boolean[] = [];
    const origUpload = services.attachment.uploadAttachment.bind(services.attachment);
    services.attachment.uploadAttachment = async (...args) => {
      uploadTxStates.push(harness.instance.kernel.tx.isInTransaction());
      return origUpload(...args);
    };

    // --- Lock-free prepare: all external HTTP, zero DB rows, zero bytes on disk ---
    const prepared = await services.clipper.prepareClipIngest(owner, CLIP_INPUT);
    expect(prepared.targetSpaceId).toBe(DEFAULT_SPACE_IDS.research);
    expect(prepared.images).toHaveLength(1);
    expect(prepared.images[0]?.origUrl).toBe(IMAGE_URL);
    expect(prepared.markdown).toContain(`![hero](${IMAGE_URL})`);
    expect(prepared.snapshotBytes).toBeInstanceOf(Uint8Array);
    expect(prepared.coverImageUrl).toBe(COVER_URL);
    expect(await services.document.listDocuments(owner)).toHaveLength(documentsBefore);
    expect(countBlobFiles(attachmentsRoot)).toBe(0);

    // --- Short commit: uploads run outside any write tx, then one document tx lands bindings ---
    const commitQueue = createPostCommitQueue();
    const committed = await services.clipper.commitClipIngest(
      owner,
      CLIP_INPUT,
      prepared,
      createExecutionContext({ transport: "rest", postCommit: commitQueue }),
    );
    expect(uploadTxStates).toEqual([false, false]);
    expect(committed.mirroredImages).toBe(1);
    expect(committed.document.sourceUrl).toBe(ARTICLE_URL);
    expect(committed.document.contentMarkdown).not.toContain(IMAGE_URL);
    expect(committed.document.contentMarkdown).toContain("/api/v1/attachments/");
    expect(committed.document.sourceMeta?.snapshotAttachmentId).toBeTruthy();
    expect(committed.document.sourceMeta?.image).toBe(COVER_URL);
    expect(committed.document.sourceMeta?.mirroredImages).toBe(1);
    expect(await services.document.listDocuments(owner)).toHaveLength(documentsBefore + 1);
    expect(countBlobFiles(attachmentsRoot)).toBe(2);
    expect(commitQueue.pendingCounts().sseEvents).toBeGreaterThan(0);
    await commitQueue.flush({
      syncAudit: harness.instance.kernel.syncAudit,
      publish: () => undefined,
    });
  });

  test("a commit that fails after uploading its blobs unlinks them and rethrows with zero orphan files", async () => {
    const harness = await createClipHarness("inkade-clip-split-rollback-");
    const owner = makeOwnerPrincipal();
    const services = harness.instance.services;
    const attachmentsRoot = join(harness.dataDir, "attachments");
    const documentsBefore = (await services.document.listDocuments(owner)).length;
    const prepared = await services.clipper.prepareClipIngest(owner, CLIP_INPUT);

    const failingClipper = new ClipperService({
      kernel: harness.instance.kernel,
      documentService: {
        createDocument: (
          principal: Principal,
          documentInput: CreateDocumentInput,
          ctx?: ExecutionContext,
        ) => services.document.createDocument(principal, documentInput, ctx),
        updateDocument: () => {
          throw new InkadeError("CONFLICT", "clip commit boom");
        },
      } as unknown as DocumentService,
      attachmentService: services.attachment,
    });

    await expectInkadeError(
      failingClipper.commitClipIngest(owner, CLIP_INPUT, prepared),
      { status: 409, code: "CONFLICT", messageIncludes: "clip commit boom" },
    );

    // Every blob the failed commit wrote is gone, and the rolled-back document row never appears.
    expect(countBlobFiles(attachmentsRoot)).toBe(0);
    expect(await services.document.listDocuments(owner)).toHaveLength(documentsBefore);
  });

  test("tagAllowlist scoped token keeps clip snapshot and mirrored image over REST and MCP", async () => {
    const restPageUrl = "https://clip-tag.example/rest-post";
    const mcpPageUrl = "https://clip-tag.example/mcp-post";
    const imageUrl = "https://clip-tag.example/hero.png";
    const harness = await startTestServer({
      prefix: "inkade-clip-tag-allowlist-",
      inMemory: true,
      clipperResolveDns: () => Promise.resolve(["93.184.216.34"]),
      clipperFetch: (input: string | URL | Request) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url === restPageUrl || url === mcpPageUrl) {
          return Promise.resolve(
            new Response(
              `<!doctype html><html><head><title>Tag Clip</title></head><body><p>Body paragraph long enough to skip the Tier-2 fallback entirely.</p><img src="${imageUrl}" alt="hero" /></body></html>`,
              { status: 200, headers: { "content-type": "text/html; charset=utf-8" } },
            ),
          );
        }
        if (url === imageUrl) {
          return Promise.resolve(
            new Response(PNG_BYTES, { status: 200, headers: { "content-type": "image/png" } }),
          );
        }
        return Promise.resolve(new Response("Not Found", { status: 404 }));
      },
    });
    const owner = makeOwnerPrincipal();
    const ownerSdk = createInkadeClient({ baseUrl: harness.baseUrl });
    const { rawToken } = await ownerSdk.tokens.create({
      name: "clip-tag-allowlist",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
        tagAllowlist: ["clipped"],
      },
    });

    const restRes = await fetch(`${harness.baseUrl}/api/v1/clips/ingest-url`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${rawToken}` },
      body: JSON.stringify({
        url: restPageUrl,
        spaceId: DEFAULT_SPACE_IDS.research,
        tags: ["clipped"],
        mirrorImages: true,
        saveHtmlSnapshot: true,
      }),
    });
    expect(restRes.status).toBe(201);
    const restPayload = (await restRes.json()) as {
      mirroredImages: number;
      document: { id: string; sourceMeta?: { snapshotAttachmentId?: string } };
    };
    expect(restPayload.mirroredImages).toBe(1);
    expect(restPayload.document.sourceMeta?.snapshotAttachmentId).toBeTruthy();

    const mcp = await connectMcpClient(harness.baseUrl, { token: rawToken });
    try {
      const result = await mcp.client.callTool({
        name: "clip_url",
        arguments: {
          url: mcpPageUrl,
          spaceId: DEFAULT_SPACE_IDS.research,
          tags: ["clipped"],
          mirrorImages: true,
          saveHtmlSnapshot: true,
        },
      });
      expect(result.isError).toBeFalsy();
      const payload = result.structuredContent as {
        mirroredImages: number;
        document: { id: string };
      };
      expect(payload.mirroredImages).toBe(1);
      const mcpDoc = await harness.instance.services.document.getDocument(
        owner,
        asDocumentId(payload.document.id),
      );
      expect(mcpDoc.sourceMeta?.snapshotAttachmentId).toBeTruthy();
    } finally {
      await mcp.close();
    }
  });

  test("same-actor concurrent clips sharing one image hash keep the surviving clip's draft and download", async () => {
    const pageA = "https://clip-race.example/a";
    const pageB = "https://clip-race.example/b";
    const imageUrl = "https://clip-race.example/hero.png";
    const harness = await createTestApp({
      prefix: "inkade-clip-race-",
      inMemory: true,
      clipperResolveDns: () => Promise.resolve(["93.184.216.34"]),
      clipperFetch: (input: string | URL | Request) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url === pageA || url === pageB) {
          return Promise.resolve(
            new Response(
              `<!doctype html><html><head><title>Race Clip</title></head><body><p>Body paragraph long enough to skip the Tier-2 fallback entirely.</p><img src="${imageUrl}" alt="hero" /></body></html>`,
              { status: 200, headers: { "content-type": "text/html; charset=utf-8" } },
            ),
          );
        }
        if (url === imageUrl) {
          return Promise.resolve(
            new Response(PNG_BYTES, { status: 200, headers: { "content-type": "image/png" } }),
          );
        }
        return Promise.resolve(new Response("Not Found", { status: 404 }));
      },
    });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const attachmentsRoot = join(harness.dataDir, "attachments");
    const inputA = { ...CLIP_INPUT, url: pageA };
    const inputB = { ...CLIP_INPUT, url: pageB };
    const preparedA = await services.clipper.prepareClipIngest(owner, inputA);
    const preparedB = await services.clipper.prepareClipIngest(owner, inputB);
    const stagedA = await services.clipper.stageClipAttachments(owner, preparedA);
    const stagedB = await services.clipper.stageClipAttachments(owner, preparedB);
    expect(stagedA.attachmentIds).toHaveLength(2);
    expect(stagedB.attachmentIds).toHaveLength(2);
    const imageA = stagedA.images[0]!;
    const imageB = stagedB.images[0]!;
    expect(imageA.uploaded.attachment.storageKey).toBe(imageB.uploaded.attachment.storageKey);
    const sharedImagePath = join(attachmentsRoot, imageA.uploaded.attachment.storageKey);
    expect(existsSync(sharedImagePath)).toBe(true);

    const failingClipper = new ClipperService({
      kernel,
      documentService: {
        createDocument: (
          principal: Principal,
          documentInput: CreateDocumentInput,
          ctx?: ExecutionContext,
        ) => services.document.createDocument(principal, documentInput, ctx),
        updateDocument: () => {
          throw new InkadeError("CONFLICT", "clip A boom");
        },
      } as unknown as DocumentService,
      attachmentService: services.attachment,
    });
    await expectInkadeError(
      failingClipper.commitClipIngest(owner, inputA, preparedA, undefined, stagedA),
      { status: 409, code: "CONFLICT", messageIncludes: "clip A boom" },
    );
    for (const id of stagedA.attachmentIds) {
      expect(await kernel.blob.getAttachmentById(owner.workspaceId, id)).toBeNull();
    }
    for (const id of stagedB.attachmentIds) {
      expect(await kernel.blob.getAttachmentById(owner.workspaceId, id)).not.toBeNull();
    }
    expect(existsSync(sharedImagePath)).toBe(true);

    const committed = await services.clipper.commitClipIngest(
      owner,
      inputB,
      preparedB,
      undefined,
      stagedB,
    );
    expect(committed.mirroredImages).toBe(1);
    expect(committed.document.sourceMeta?.snapshotAttachmentId).toBeTruthy();
    const downloaded = await services.attachment.downloadAttachment(
      owner,
      imageB.uploaded.attachment.id,
    );
    expect(downloaded.bytes).toEqual(PNG_BYTES);
    expect(existsSync(sharedImagePath)).toBe(true);
  });

  test("single image bind failure commits the document and cleans up the failed draft", async () => {
    const harness = await createClipHarness("inkade-clip-bind-fail-");
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const attachmentsRoot = join(harness.dataDir, "attachments");
    const prepared = await services.clipper.prepareClipIngest(owner, CLIP_INPUT);
    const staged = await services.clipper.stageClipAttachments(owner, prepared);
    const image = staged.images[0]!;
    const imagePath = join(attachmentsRoot, image.uploaded.attachment.storageKey);
    const snapshotId = staged.snapshot!.attachment.id;
    const origBind = services.attachment.bindToEntity.bind(services.attachment);
    services.attachment.bindToEntity = async (principal, attachmentId, input, ctx) => {
      if (attachmentId === image.uploaded.attachment.id) {
        throw new Error("simulated image bind failure");
      }
      return origBind(principal, attachmentId, input, ctx);
    };
    let committed: Awaited<ReturnType<typeof services.clipper.commitClipIngest>>;
    try {
      committed = await services.clipper.commitClipIngest(
        owner,
        CLIP_INPUT,
        prepared,
        undefined,
        staged,
      );
    } finally {
      services.attachment.bindToEntity = origBind;
    }
    expect(committed.mirroredImages).toBe(0);
    expect(committed.document.sourceMeta?.snapshotAttachmentId).toBe(snapshotId);
    expect(committed.document.contentMarkdown).toContain(IMAGE_URL);
    expect(
      await kernel.blob.getAttachmentById(owner.workspaceId, image.uploaded.attachment.id),
    ).toBeNull();
    expect(await kernel.blob.getAttachmentById(owner.workspaceId, snapshotId)).not.toBeNull();
    expect(existsSync(imagePath)).toBe(false);
  });

  test("a reclaimed staged draft during bind aborts the commit and cleans remaining drafts", async () => {
    const harness = await createClipHarness("inkade-clip-reclaimed-race-");
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const attachmentsRoot = join(harness.dataDir, "attachments");
    const documentsBefore = (await services.document.listDocuments(owner)).length;
    const prepared = await services.clipper.prepareClipIngest(owner, CLIP_INPUT);
    const staged = await services.clipper.stageClipAttachments(owner, prepared);
    const image = staged.images[0]!;
    const origBind = services.attachment.bindToEntity.bind(services.attachment);
    services.attachment.bindToEntity = async (principal, attachmentId, input, ctx) => {
      if (attachmentId === image.uploaded.attachment.id) {
        throw new InkadeError("CONFLICT", "reclaimed", {
          attachmentStatus: "reclaimed",
          attachmentId,
        });
      }
      return origBind(principal, attachmentId, input, ctx);
    };
    try {
      await expectInkadeError(
        services.clipper.commitClipIngest(owner, CLIP_INPUT, prepared, undefined, staged),
        { status: 409, code: "CONFLICT" },
      );
    } finally {
      services.attachment.bindToEntity = origBind;
    }
    expect(await kernel.blob.listAttachments(owner.workspaceId)).toHaveLength(0);
    expect(countBlobFiles(attachmentsRoot)).toBe(0);
    expect(await services.document.listDocuments(owner)).toHaveLength(documentsBefore);
  });

  test("lookupByUrl prefers full-page clip with highlights over newer extension-region-picker fragment", async () => {
    const harness = await createClipHarness("inkade-clip-region-shadow-");
    const { services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const url = "http://example.test/region-shadow-service";
    const full = await services.document.createDocument(owner, {
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      kind: "clip",
      title: "Full Article",
      contentMarkdown: "Full body text.",
      sourceUrl: url,
      sourceMeta: { extractor: "extension-defuddle-full" },
    });
    await harness.instance.kernel.object.createComment(owner.workspaceId, {
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      targetType: "document",
      targetId: full.id,
      anchorKind: "text_quote",
      anchor: { quote: "Full body text.", prefixContext: "", suffixContext: "" },
      color: "amber",
      bodyMarkdown: "hl",
      authorType: "human",
      authorName: "Owner",
    });
    await services.document.createDocument(owner, {
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      kind: "clip",
      title: "Region Card",
      contentMarkdown: "Fragment only.",
      sourceUrl: url,
      sourceMeta: { extractor: "extension-region-picker" },
    });

    const lookup = await services.clipper.lookupByUrl(owner, url);
    expect(lookup.found).toBe(true);
    expect(lookup.document?.id).toBe(full.id);
    expect(lookup.comments).toHaveLength(1);
  });

  test("inbox feed excludes resolved comment replies even with includeRead=true while preserving snoozed docs", async () => {
    const harness = await createClipHarness("inkade-inbox-resolved-reply-");
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const spaceId = asSpaceId(DEFAULT_SPACE_IDS.research);
    const doc = await services.document.createDocument(owner, {
      spaceId,
      kind: "article",
      title: "Comment Host Doc",
      contentMarkdown: "Verify resolved reply exclusion.",
    });
    const snoozedDoc = await services.document.createDocument(owner, {
      spaceId,
      kind: "clip",
      title: "Snoozed Clip Doc",
      contentMarkdown: "Should remain visible when includeRead=true.",
    });
    await kernel.proseTree.updateDocument(owner.workspaceId, snoozedDoc.id, {
      triage: {
        snoozedUntil: new Date(Date.now() + 86_400_000).toISOString(),
        archived: false,
        markedUnread: false,
      },
    });
    const root = await kernel.object.createComment(owner.workspaceId, {
      spaceId,
      targetType: "document",
      targetId: doc.id,
      anchorKind: "entity",
      bodyMarkdown: "Root note",
      authorType: "human",
      authorName: "Owner",
    });
    const reply = await kernel.object.createComment(owner.workspaceId, {
      spaceId,
      targetType: "document",
      targetId: doc.id,
      parentId: root.id,
      anchorKind: "entity",
      bodyMarkdown: "Resolved agent reply",
      authorType: "agent",
      authorName: "Agent",
    });
    await kernel.object.updateCommentStatus(owner.workspaceId, reply.id, {
      status: "resolved",
      resolvedAt: new Date().toISOString(),
      resolvedByType: "human",
    });
    await kernel.object.updateCommentStatus(owner.workspaceId, root.id, {
      status: "resolved",
      resolvedAt: new Date().toISOString(),
      resolvedByType: "human",
    });

    const feedRes = await harness.instance.app.request(
      "http://inkade.test/api/v1/inbox/feed?includeRead=true",
    );
    expect(feedRes.status).toBe(200);
    const body = (await feedRes.json()) as {
      readonly items: ReadonlyArray<{ readonly kind: string; readonly documentId?: string }>;
      readonly counts: { readonly comment_reply: number };
    };
    expect(body.counts.comment_reply).toBe(0);
    expect(body.items.some((item) => item.kind === "comment_reply")).toBe(false);
    expect(body.items.some((item) => item.kind === "triage" && item.documentId === snoozedDoc.id)).toBe(true);
  });
});
