import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { InkadeError, type CreateDocumentInput } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import {
  createExecutionContext,
  type ExecutionContext,
} from "../application/execution-context.ts";
import { createPostCommitQueue } from "../application/post-commit.ts";
import {
  createTestApp,
  expectInkadeError,
  makeOwnerPrincipal,
  registerAutoCleanup,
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
  test("prepareClipIngest does zero DB and zero disk writes; commitClipIngest lands the document, snapshot and mirrored image", async () => {
    const harness = await createClipHarness("inkade-clip-split-");
    const owner = makeOwnerPrincipal();
    const services = harness.instance.services;
    const attachmentsRoot = join(harness.dataDir, "attachments");
    const documentsBefore = (await services.document.listDocuments(owner)).length;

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

    // --- Short commit: one document, snapshot + mirrored image on disk, markdown rewritten ---
    const commitQueue = createPostCommitQueue();
    const committed = await harness.instance.kernel.withTx(() =>
      services.clipper.commitClipIngest(
        owner,
        CLIP_INPUT,
        prepared,
        createExecutionContext({ transport: "rest", postCommit: commitQueue }),
      ),
    );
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
      harness.instance.kernel.withTx(() =>
        failingClipper.commitClipIngest(owner, CLIP_INPUT, prepared),
      ),
      { status: 409, code: "CONFLICT", messageIncludes: "clip commit boom" },
    );

    // Every blob the failed commit wrote is gone, and the rolled-back document row never appears.
    expect(countBlobFiles(attachmentsRoot)).toBe(0);
    expect(await services.document.listDocuments(owner)).toHaveLength(documentsBefore);
  });
});
