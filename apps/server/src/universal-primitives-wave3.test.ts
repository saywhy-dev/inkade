import { afterEach, describe, expect, test } from "bun:test";
import { asSpaceId } from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import {
  cleanupAllTestServers,
  expectInkadeError,
  startTestServer,
  TINY_PNG_BYTES,
} from "./test/harness.ts";

afterEach(cleanupAllTestServers);

describe("Universal Primitives Wave 3 (G3 transparent voice merge & G6A attachment FTS)", () => {
  test("G3 merge_notes preserves user shorthand skeleton, folds raw transcript in <details>, extracts action items, and rolls back via batchId", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-wave3-g3-" });
    const sdk = createInkadeClient({ baseUrl });

    instance.services.ingest.setTestTransport({
      allowLocalForTest: true,
      resolveDns: () => Promise.resolve(["93.184.216.34"]),
      fetchFn: (input: RequestInfo | URL) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        if (url.includes("whisper.local")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                text: "会议结论：我们需要推进 Q3 知识库体验优化。TODO: 完成语音融合测试验证。Action: 下周前同步接口规范给客户端。",
                language: "zh",
                duration: 18.4,
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            ),
          );
        }
        return Promise.resolve(new Response("Not found", { status: 404 }));
      },
    });

    await instance.kernel.workspaceAuth.upsertAiSettings(DEFAULT_WORKSPACE_ID, {
      baseUrl: "https://whisper.local/v1",
      apiKey: "sk-wave3-whisper-test",
    });

    const targetDoc = await sdk.documents.create({
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      kind: "article",
      title: "Q3 同步纪要",
      contentMarkdown: "# 原始纪要\n\n- 原始手记要点 A",
    });

    const fakeWav = new Blob([new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x00, 0x00])], {
      type: "audio/wav",
    });

    const res = await sdk.ingestAudio.transcribe({
      file: fakeWav,
      filename: "q3-sync.wav",
      target: "document",
      targetDocumentId: targetDoc.id,
      mode: "merge_notes",
      languageHint: "zh-en",
      userNotesMarkdown: "- 原始手记要点 A\n- 补充手记要点 B",
    });

    expect(res.mode).toBe("merge_notes");
    expect(res.document?.id).toBe(targetDoc.id);
    expect(res.batchId).toMatch(/^bat_/);
    const mergeBatchLogs = await instance.kernel.syncAudit.listAuditLogsByBatch(
      DEFAULT_WORKSPACE_ID,
      res.batchId!,
    );
    expect(mergeBatchLogs.some((log) => log.documentId === targetDoc.id && log.reversible)).toBe(
      true,
    );
    expect(res.suggestedActionItems?.length).toBeGreaterThanOrEqual(2);
    expect(
      res.suggestedActionItems?.some((item) => item.includes("完成语音融合测试验证")),
    ).toBe(true);

    const updated = await sdk.documents.get(targetDoc.id);
    expect(updated.contentMarkdown).toContain("原始手记要点 A");
    expect(updated.contentMarkdown).toContain("补充手记要点 B");
    expect(updated.contentMarkdown).toContain("<details>");
    expect(updated.contentMarkdown).toContain("</details>");
    expect(updated.contentMarkdown).toContain("/api/v1/attachments/");

    // Roll back the voice merge cleanly via batchId
    const rollback = await sdk.auditLogs.rollbackBatch(res.batchId!);
    expect(rollback.rolledBackCount).toBeGreaterThanOrEqual(1);

    const reverted = await sdk.documents.get(targetDoc.id);
    expect(reverted.contentMarkdown).toBe("# 原始纪要\n\n- 原始手记要点 A");
  });

  test("G6A attachment extractedText indexes into FTS without polluting document Markdown and enforces write scope", async () => {
    const { baseUrl } = await startTestServer({ prefix: "inkade-wave3-g6a-" });
    const sdk = createInkadeClient({ baseUrl });

    const doc = await sdk.documents.create({
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      kind: "article",
      title: "白板架构草图",
      contentMarkdown: "# 白板架构草图\n\n这里只有一句话说明。",
    });

    const uploaded = await sdk.attachments.upload({
      documentId: doc.id,
      filename: "whiteboard.png",
      mimeType: "image/png",
      data: TINY_PNG_BYTES,
      extractedText: "QuantumCacheRouter sharding protocol v7",
    });

    expect(uploaded.attachment.extractionStatus).toBe("ready");
    expect(uploaded.attachment.extractedText).toContain("QuantumCacheRouter");

    const hits1 = await sdk.search.query({ q: "QuantumCacheRouter", limit: 10 });
    expect(hits1.hits.some((h) => h.documentId === doc.id)).toBe(true);

    // Update extracted text via dedicated endpoint
    const updatedAtt = await sdk.attachments.setExtractedText(
      uploaded.attachment.id,
      "NebulaIndexCoordinator pipeline stage",
    );
    expect(updatedAtt.extractionStatus).toBe("ready");
    expect(updatedAtt.extractedText).toContain("NebulaIndexCoordinator");

    const hits2 = await sdk.search.query({ q: "NebulaIndexCoordinator", limit: 10 });
    expect(hits2.hits.some((h) => h.documentId === doc.id)).toBe(true);

    // Parent document Markdown remains completely clean
    const docAfter = await sdk.documents.get(doc.id);
    expect(docAfter.contentMarkdown).toBe("# 白板架构草图\n\n这里只有一句话说明。");

    // Read-only token must fail closed on setExtractedText
    const readTokenRes = await sdk.tokens.create({
      name: "wave3-readonly",
      scope: {
        permission: "read",
        spaceIds: [asSpaceId(DEFAULT_SPACE_IDS.research)],
      },
    });
    const readSdk = createInkadeClient({
      baseUrl,
      token: readTokenRes.rawToken,
    });

    await expectInkadeError(
      readSdk.attachments.setExtractedText(uploaded.attachment.id, "Unauthorized write"),
      { status: 403, code: "FORBIDDEN" },
    );
  });

  test("target=transcript transcribes audio and returns formattedMarkdown + downloadUrl without creating an orphan document", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-wave3-transcript-" });
    const sdk = createInkadeClient({ baseUrl });

    instance.services.ingest.setTestTransport({
      allowLocalForTest: true,
      resolveDns: () => Promise.resolve(["93.184.216.34"]),
      fetchFn: (input: RequestInfo | URL) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        if (url.includes("whisper.local")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                text: "Draft voice supplement without creating a duplicate clip.",
                language: "en",
                duration: 6.2,
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            ),
          );
        }
        return Promise.resolve(new Response("Not found", { status: 404 }));
      },
    });

    await instance.kernel.workspaceAuth.upsertAiSettings(DEFAULT_WORKSPACE_ID, {
      baseUrl: "https://whisper.local/v1",
      apiKey: "sk-wave3-transcript-test",
    });

    const docsBefore = await sdk.documents.list();
    const fakeWav = new Blob([new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x00, 0x00])], {
      type: "audio/wav",
    });

    const rawRes = await sdk.ingestAudio.transcribe({
      file: fakeWav,
      filename: "draft-raw.wav",
      target: "transcript",
      mode: "raw_only",
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
    });
    expect(rawRes.text).toBe("Draft voice supplement without creating a duplicate clip.");
    expect(rawRes.document).toBeNull();
    expect(rawRes.node).toBeNull();
    expect(rawRes.assetId).toBeNull();
    expect(rawRes.attachmentId).toMatch(/^att_/);
    expect(rawRes.downloadUrl).toContain(`/api/v1/attachments/${rawRes.attachmentId}`);
    expect(rawRes.formattedMarkdown).toContain(rawRes.downloadUrl ?? "");

    const mergedRes = await sdk.ingestAudio.transcribe({
      file: fakeWav,
      filename: "draft-merge.wav",
      target: "transcript",
      mode: "merge_notes",
      userNotesMarkdown: "- Existing draft step",
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
    });
    expect(mergedRes.document).toBeNull();
    expect(mergedRes.node).toBeNull();
    expect(mergedRes.assetId).toBeNull();
    expect(mergedRes.formattedMarkdown).toContain("- Existing draft step");
    expect(mergedRes.formattedMarkdown).toContain("Draft voice supplement without creating a duplicate clip.");
    expect(mergedRes.formattedMarkdown).toContain(mergedRes.downloadUrl ?? "");

    // Zero orphan documents and zero null-companion document_assets were created; once the draft
    // lease expires, orphan GC cleanly reclaims the abandoned audio attachment.
    const docsAfter = await sdk.documents.list();
    expect(docsAfter.length).toBe(docsBefore.length);
    const futureLeaseIso = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
    const orphans = await instance.kernel.blob.findOrphanCandidates(
      DEFAULT_WORKSPACE_ID,
      futureLeaseIso,
      { attachmentIds: [rawRes.attachmentId, mergedRes.attachmentId] },
    );
    expect(orphans.map((b) => b.id).sort()).toEqual(
      [rawRes.attachmentId, mergedRes.attachmentId].sort(),
    );

    // Daily-only write token can transcribe for Daily without requiring Inbox write permission.
    const dailyOnlyToken = await sdk.tokens.create({
      name: "transcript-daily-only",
      scope: {
        permission: "write",
        spaceIds: [asSpaceId(DEFAULT_SPACE_IDS.daily)],
      },
    });
    const dailySdk = createInkadeClient({ baseUrl, token: dailyOnlyToken.rawToken });
    const dailyTranscriptRes = await dailySdk.ingestAudio.transcribe({
      file: fakeWav,
      filename: "daily-only.wav",
      target: "transcript",
      dailyDate: "2026-12-24",
    });
    expect(dailyTranscriptRes.document).toBeNull();
    expect(dailyTranscriptRes.assetId).toBeNull();
    expect(dailyTranscriptRes.text).toContain("Draft voice supplement");

    // Read-only token fails closed with 403 before invoking Whisper.
    const readTokenRes = await sdk.tokens.create({
      name: "transcript-readonly",
      scope: {
        permission: "read",
        spaceIds: [asSpaceId(DEFAULT_SPACE_IDS.research)],
      },
    });
    const readSdk = createInkadeClient({ baseUrl, token: readTokenRes.rawToken });
    await expectInkadeError(
      readSdk.ingestAudio.transcribe({
        file: fakeWav,
        filename: "forbidden.wav",
        target: "transcript",
        spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      }),
      { status: 403, code: "FORBIDDEN" },
    );
  });
});
