import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  asAttachmentId,
  asDocumentId,
  asSpaceId,
  sha256Hex,
  SYNC_WIRE_PROTOCOL_VERSION,
  type DocumentRecord,
  type SyncPushRequest,
} from "@inkade/core";
import { initInkadeI18n } from "@inkade/i18n";
import type { InkadeClient } from "@inkade/sdk";
import { makeSampleArticle } from "../test-helpers/fixtures.ts";
import { installWebExtMock, type InstalledWebExtMock } from "../test-helpers/mock-webext.ts";
import { saveClipperSettingsForTests } from "../test-helpers/seed-connection.ts";
import { syncClipPage } from "./clip-sync.ts";
import { allocateSessionDnrRuleIds } from "./dnr-rules.ts";
import {
  fallbackFailedPreparedImages,
  prepareClipImages,
  rewriteMarkdownImageUrls,
  type PreparedClipImage,
} from "./image-mirror.ts";
import { submitClipViaBackground } from "../ui/shared/submitClipViaBackground.ts";
import { CLIPPER_MESSAGES } from "../shared/runtime-protocol.ts";

function makeDoc(id: string): DocumentRecord {
  return {
    id: asDocumentId(id),
    workspaceId: "ws_1" as DocumentRecord["workspaceId"],
    spaceId: asSpaceId("spc_inbox"),
    kind: "clip",
    title: "Wave3 Doc",
    slug: id,
    dailyDate: null,
    contentMarkdown: "Body",
    contentText: "Body",
    excerpt: "Body",
    tags: [],
    sourceUrl: "https://example.com/wave3",
    sourceMeta: {},
    properties: null,
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: "2026-12-23T00:00:00.000Z",
    updatedAt: "2026-12-23T00:00:00.000Z",
    visibility: "user",
    trustTier: "owner_authored",
    ownerAttestedAt: null,
    ownerAttestedBy: null,
    ownerAttestedHash: null,
    triage: null,
    icon: null,
    docStatus: null,
    trashGeneration: null,
  };
}

describe("Wave 3B Lane 2 Clipper core/security remediations", () => {
  let webExt: InstalledWebExtMock | null = null;

  beforeEach(async () => {
    initInkadeI18n("zh-CN");
    webExt = installWebExtMock();
    await saveClipperSettingsForTests({
      serverUrl: "https://api.inkade.test",
      token: "ink_wave3",
    });
  });

  afterEach(() => {
    webExt?.restore();
    webExt = null;
    initInkadeI18n("zh-CN");
  });

  test("EXT-4: persistPersonalNoteComment passes deterministic idempotencyKey derived from (documentId, note hash)", async () => {
    const article = makeSampleArticle({ imageUrls: [], htmlSnapshot: "" });
    const captured: Array<{ readonly targetId: string; readonly key: string | undefined }> = [];
    const client = {
      sync: {
        push: (req: SyncPushRequest) => {
          const mut = req.mutations[0]!;
          const docId =
            mut.op.op === "object.upsert" && mut.op.entityType === "document"
              ? mut.op.entityId
              : "doc_fixed";
          return Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: "h",
            syncEpoch: "ep_1",
            serverCurrentSeq: 1,
            workspaceSchemaVersion: 4,
            results: [
              {
                mutationId: mut.mutationId,
                status: "applied" as const,
                canonicalEntityId: docId,
                newVersion: 1,
                entity: makeDoc(docId),
              },
            ],
          });
        },
      },
      comments: {
        create: (
          input: { readonly targetId: string },
          options?: { readonly idempotencyKey?: string | undefined },
        ) => {
          captured.push({ targetId: input.targetId, key: options?.idempotencyKey });
          return Promise.resolve({ id: `cmt_${captured.length}` });
        },
      },
    } as unknown as InkadeClient;

    const docId = asDocumentId("doc_wave3_note");
    await syncClipPage(client, {
      extracted: article,
      entityId: docId,
      spaceId: asSpaceId("spc_inbox"),
      personalNote: "  Deterministic note  ",
      mirrorImages: false,
      saveHtmlSnapshot: false,
      tags: [],
    });
    await syncClipPage(client, {
      extracted: article,
      entityId: docId,
      spaceId: asSpaceId("spc_inbox"),
      personalNote: "Deterministic note",
      mirrorImages: false,
      saveHtmlSnapshot: false,
      tags: [],
    });
    await syncClipPage(client, {
      extracted: article,
      entityId: docId,
      spaceId: asSpaceId("spc_inbox"),
      personalNote: "Different note",
      mirrorImages: false,
      saveHtmlSnapshot: false,
      tags: [],
    });

    const expectedKey = `clipper-note:${sha256Hex(`${docId}\n${sha256Hex("Deterministic note")}`)}`;
    expect(captured[0]?.key).toBe(expectedKey);
    expect(captured[1]?.key).toBe(expectedKey);
    expect(captured[2]?.key).not.toBe(expectedKey);
  });

  test("EXT-16: rewriteMarkdownImageUrls skips code blocks, handles prefix URLs, and only touches image destinations", () => {
    const shortUrl = "https://cdn.example.com/a.png";
    const longUrl = "https://cdn.example.com/a.png?v=2";
    const wikiUrl = "https://en.wikipedia.org/wiki/Foo_(bar).png";
    const attShort = "/api/v1/attachments/att_short/download";
    const attLong = "/api/v1/attachments/att_long/download";
    const attWiki = "/api/v1/attachments/att_wiki/download";

    const md = [
      `![short](${shortUrl})`,
      `![long](${longUrl} "title")`,
      `![angle](<${shortUrl}>)`,
      `![wiki](${wikiUrl})`,
      `Plain link [pic](${shortUrl}) and raw ${shortUrl}`,
      "```markdown",
      `![inside-fence](${shortUrl})`,
      "```",
      "~~~md",
      `![inside-tilde](${longUrl})`,
      "~~~",
      `Inline code \`![inline](${shortUrl})\` stays untouched.`,
    ].join("\n");

    const rewritten = rewriteMarkdownImageUrls(
      md,
      new Map([
        [shortUrl, attShort],
        [longUrl, attLong],
        [wikiUrl, attWiki],
      ]),
    );
    expect(rewritten).toContain(`![short](${attShort})`);
    expect(rewritten).toContain(`![long](${attLong} "title")`);
    expect(rewritten).toContain(`![angle](<${attShort}>)`);
    expect(rewritten).toContain(`![wiki](${attWiki})`);
    expect(rewritten).toContain(`Plain link [pic](${shortUrl}) and raw ${shortUrl}`);
    expect(rewritten).toContain(`![inside-fence](${shortUrl})`);
    expect(rewritten).toContain(`![inside-tilde](${longUrl})`);
    expect(rewritten).toContain(`Inline code \`![inline](${shortUrl})\` stays untouched.`);

    const failedImg: PreparedClipImage = {
      originalUrl: shortUrl,
      attachmentId: asAttachmentId("att_short"),
      downloadUrl: attShort,
      filename: "a.png",
      mimeType: "image/png",
      bytes: new Uint8Array([1]),
      sha256: "a".repeat(64),
    };
    const rolledBack = fallbackFailedPreparedImages(rewritten, [failedImg]);
    expect(rolledBack).toContain(`![short](${shortUrl})`);
    expect(rolledBack).toContain(`![long](${attLong} "title")`);
  });

  test("EXT-10: prepareClipImages logs non-network errors without mislabeling as network_offline", async () => {
    const origWarn = console.warn;
    const warnings: string[] = [];
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map(String).join(" "));
    };
    try {
      const res = await prepareClipImages({
        originalMarkdown: "![a](https://cdn.example.com/a.png)",
        imageUrls: ["https://cdn.example.com/a.png"],
        fetchFn: () => Promise.reject(new RangeError("invalid internal state")),
      });
      expect(res.failedImages).toBe(1);
      expect(warnings.some((w) => w.includes("Unexpected non-network error"))).toBe(true);
    } finally {
      console.warn = origWarn;
    }
  });

  test("EXT-22: allocateSessionDnrRuleIds fails closed when Web Crypto CSPRNG is missing", () => {
    const origCrypto = Object.getOwnPropertyDescriptor(globalThis, "crypto");
    Object.defineProperty(globalThis, "crypto", {
      value: undefined,
      configurable: true,
      writable: true,
    });
    try {
      expect(() => allocateSessionDnrRuleIds({ count: 1 })).toThrow(/Web Crypto CSPRNG/);
    } finally {
      if (origCrypto) Object.defineProperty(globalThis, "crypto", origCrypto);
    }
  });

  test("L4-P3-8: submitClipViaBackground returns null when background returns null/undefined", async () => {
    webExt?.restore();
    webExt = installWebExtMock({
      runtimeSendMessage: () => Promise.resolve(undefined),
    });
    expect(
      await submitClipViaBackground({ type: CLIPPER_MESSAGES.flushOfflineQueue }, "fallback"),
    ).toBeNull();
  });
});
