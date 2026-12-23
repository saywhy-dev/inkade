import { afterEach, describe, expect, test } from "bun:test";
import { zipSync } from "fflate";
import { asSpaceId, type PublishableInkadeEvent } from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import { createExecutionContext } from "./application/execution-context.ts";
import { createPostCommitQueue } from "./application/post-commit.ts";
import { validateAiEndpointUrl } from "./services/ai-provider-factory.ts";
import {
  buildMinimalPdfBytes,
  cleanupAllTestServers,
  createTestApp,
  expectInkadeError,
  makeOwnerPrincipal,
  startTestServer,
  TINY_PNG_BYTES,
} from "./test/harness.ts";

afterEach(cleanupAllTestServers);

const startPhase44Server = () =>
  startTestServer({ prefix: "inkade-import-ingest-test-" });

describe("V6 Phase 44: Import Hub, Native PDF, Omnichannel Ingest & Outliner Mirror", () => {
  test("Obsidian ZIP & Notion ZIP import preview, commit, schema sync, wikilink rebind & batch rollback", async () => {
    const { baseUrl } = await startPhase44Server();
    const sdk = createInkadeClient({ baseUrl });

    const obsidianZip = zipSync({
      "Engineering/Design Doc.md": new TextEncoder().encode(
        [
          "---",
          "status: draft",
          "tags: [architecture, backend]",
          "aliases: [SysDesign]",
          "---",
          "# Design Doc",
          "",
          "Linked to [[Engineering/Roadmap]] and embedded ![[diagram.png]].",
          "",
          "```ts",
          "const keepCode = '[[Engineering/Roadmap]]';",
          "```",
        ].join("\n"),
      ),
      "Engineering/Roadmap.md": new TextEncoder().encode("# Q4 Roadmap\n\nTargets #planning"),
      "attachments/diagram.png": TINY_PNG_BYTES,
    });

    const obsidianB64 = Buffer.from(obsidianZip).toString("base64");
    const preview = await sdk.importHub.preview({
      format: "obsidian",
      filename: "vault.zip",
      payloadBase64: obsidianB64,
      conflictPolicy: "rename",
    });

    expect(preview.items).toHaveLength(2);
    expect(preview.spacesToCreate).toBeGreaterThanOrEqual(1);
    expect(preview.attachmentsToImport).toBe(1);
    expect(preview.wikilinksToRebind).toBeGreaterThanOrEqual(2);

    const committed = await sdk.importHub.commit({
      format: "obsidian",
      filename: "vault.zip",
      payloadBase64: obsidianB64,
      conflictPolicy: "rename",
    });

    expect(committed.createdDocumentIds).toHaveLength(2);
    expect(committed.attachmentIds).toHaveLength(1);
    expect(committed.createdSpaceIds.length).toBeGreaterThanOrEqual(1);
    expect(committed.wikilinksReboundCount).toBeGreaterThanOrEqual(2);

    const docsAfterCommit = await sdk.documents.list({ limit: 50 });
    const designSummary = docsAfterCommit.find((d) => d.title === "Design Doc");
    expect(designSummary).toBeDefined();
    const designFull = await sdk.documents.get(designSummary!.id);
    expect(designFull.contentMarkdown).toContain("/api/v1/attachments/");
    expect(designFull.contentMarkdown).toContain("[[Roadmap]]");
    expect(designFull.contentMarkdown).toContain("const keepCode = '[[Engineering/Roadmap]]';");

    // Notion ZIP export with trailing UUIDs + CSV database columns -> space property schema
    const notionZip = zipSync({
      "Specs a1b2c3d4e5f6789012345678901234ef/Tracker 1234567890abcdef1234567890abcdef.csv":
        new TextEncoder().encode(
          "Name,Owner,Priority\nLaunch Checklist,Euan,P1\nSecurity Audit,Alex,P0\n",
        ),
      "Specs a1b2c3d4e5f6789012345678901234ef/API Spec fedcba9876543210fedcba9876543210.md":
        new TextEncoder().encode("# API Spec\n\nSee [Launch Checklist](Tracker%20row.md)\n"),
    });
    const notionCommit = await sdk.importHub.commit({
      format: "notion",
      filename: "notion.zip",
      payloadBase64: Buffer.from(notionZip).toString("base64"),
      targetSpaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
    });
    expect(notionCommit.createdDocumentIds.length).toBeGreaterThanOrEqual(3);
    expect(notionCommit.schemaUpdatedSpaceIds.length).toBeGreaterThanOrEqual(1);

    const schemas = await sdk.propertySchemas.list({
      entityType: "document",
      scopeType: "space",
      scopeId: notionCommit.schemaUpdatedSpaceIds[0]!,
    });
    const targetSchema = schemas.find((s) => s.scopeId === notionCommit.schemaUpdatedSpaceIds[0]);
    expect(targetSchema?.fields.some((f) => f.key === "owner")).toBe(true);

    // Atomic batch rollback with purgeCreated removes imported Obsidian docs and empty imported spaces
    const rolled = await sdk.auditLogs.rollbackBatch(committed.batchId, {
      force: true,
      purgeCreated: true,
    });
    expect(rolled.rolledBackCount).toBeGreaterThanOrEqual(2);
    expect(rolled.deletedDocumentIds).toHaveLength(2);

    const docsAfterRollback = await sdk.documents.list({ limit: 50 });
    expect(docsAfterRollback.some((d) => d.id === designSummary!.id)).toBe(false);
  });

  test("Readwise CSV dedupe and HTML defuddle import", async () => {
    const { baseUrl } = await startPhase44Server();
    const sdk = createInkadeClient({ baseUrl });

    const csvPayload = [
      "Title,Author,URL,Highlight,Note,Tags",
      '"Designing Data Intensive Apps","Martin Kleppmann","https://dataintensive.net/ch1","Reliability means continuing to work correctly.","Key invariant","systems,db"',
      '"Designing Data Intensive Apps","Martin Kleppmann","https://dataintensive.net/ch1","Scalability describes a system capacity to cope with load.","Second insight","systems,db"',
    ].join("\n");

    const first = await sdk.importHub.commit({
      format: "readwise",
      filename: "readwise.csv",
      payloadText: csvPayload,
      conflictPolicy: "skip",
    });
    expect(first.createdDocumentIds).toHaveLength(1);
    const readwiseDoc = await sdk.documents.get(first.createdDocumentIds[0]!);
    expect(readwiseDoc.contentMarkdown).toContain("Reliability means continuing to work correctly.");
    expect(readwiseDoc.contentMarkdown).toContain("Scalability describes a system capacity");

    const duplicateReimport = await sdk.importHub.commit({
      format: "readwise",
      filename: "readwise.csv",
      payloadText: csvPayload,
      conflictPolicy: "skip",
    });
    expect(duplicateReimport.createdDocumentIds).toHaveLength(0);
    expect(duplicateReimport.skippedCount).toBe(1);

    const htmlCommit = await sdk.importHub.commit({
      format: "html",
      filename: "essay.html",
      payloadText:
        "<html><head><title>Clean Architecture Notes</title></head><body><nav>Menu</nav><article><h1>Clean Architecture Notes</h1><p>Dependencies always point inward toward domain rules.</p></article></body></html>",
    });
    expect(htmlCommit.createdDocumentIds).toHaveLength(1);
    const htmlDoc = await sdk.documents.get(htmlCommit.createdDocumentIds[0]!);
    expect(htmlDoc.contentMarkdown).toContain("Dependencies always point inward");
  });

  test("Native PDF workspace upload, Range stream, TokenScope isolation, page chunks, annotations & distill", async () => {
    const { baseUrl } = await startPhase44Server();
    const sdk = createInkadeClient({ baseUrl });

    const pdfBytes = buildMinimalPdfBytes([
      "Quantum Fourier Transform accelerates eigenvalue estimation in page one.",
      "Phase estimation circuit architecture overview in page two.",
    ]);
    const pdfBlob = new Blob([new Uint8Array(pdfBytes)], { type: "application/pdf" });

    const uploaded = await sdk.pdf.upload({
      file: pdfBlob,
      filename: "quantum-paper.pdf",
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      title: "Quantum Paper Study",
    });

    expect(uploaded.asset.pageCount).toBe(2);
    expect(uploaded.asset.extractedPages).toHaveLength(2);
    expect(uploaded.asset.extractedPages?.[0]?.text).toContain("Quantum Fourier Transform");

    // Full download returns HTTP 200 with inline PDF disposition and application/pdf.
    const fullRes = await fetch(`${baseUrl}/api/v1/pdf-assets/${uploaded.asset.id}/file`);
    expect(fullRes.status).toBe(200);
    expect(fullRes.headers.get("content-type")).toBe("application/pdf");
    expect(fullRes.headers.get("content-disposition")).toContain("inline;");
    expect(fullRes.headers.get("accept-ranges")).toBe("bytes");
    expect(new TextDecoder().decode(await fullRes.arrayBuffer())).toBe(
      new TextDecoder().decode(pdfBytes),
    );

    // Range request returns HTTP 206 Partial Content
    const rangeRes = await fetch(
      `${baseUrl}/api/v1/pdf-assets/${uploaded.asset.id}/file`,
      { headers: { range: "bytes=0-7" } },
    );
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get("content-range")).toBe(`bytes 0-7/${pdfBytes.byteLength}`);
    expect(await rangeRes.text()).toBe("%PDF-1.4");

    const unsatisfiablePdfRes = await fetch(
      `${baseUrl}/api/v1/pdf-assets/${uploaded.asset.id}/file`,
      { headers: { range: `bytes=${pdfBytes.byteLength + 10}-${pdfBytes.byteLength + 20}` } },
    );
    expect(unsatisfiablePdfRes.status).toBe(416);
    expect(unsatisfiablePdfRes.headers.get("content-range")).toBe(
      `bytes */${pdfBytes.byteLength}`,
    );

    // TokenScope isolation rejects cross-space token reading research PDF
    const { rawToken: inboxOnlyToken } = await sdk.tokens.create({
      name: "inbox-only-agent",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.inbox],
        includeDescendants: false,
      },
    });
    const scopedRes = await fetch(
      `${baseUrl}/api/v1/pdf-assets/${uploaded.asset.id}/file`,
      { headers: { authorization: `Bearer ${inboxOnlyToken}` } },
    );
    // A hidden PDF asset is indistinguishable from an absent one (existence-oracle elimination).
    expect(scopedRes.status).toBe(404);
    const absentAssetRes = await fetch(`${baseUrl}/api/v1/pdf-assets/ast_zzzzzzzzzzzz9999/file`, {
      headers: { authorization: `Bearer ${inboxOnlyToken}` },
    });
    expect(absentAssetRes.status).toBe(404);

    // Searchable FTS + PDF page chunk indexing
    const ftsHits = await sdk.search.query({ q: "eigenvalue" });
    expect(ftsHits.hits.some((h) => h.documentId === uploaded.document.id)).toBe(true);

    // Create PDF coordinate annotation -> automatically appends companion outline citation node
    const annResult = await sdk.pdf.createAnnotation(uploaded.asset.id, {
      page: 2,
      rects: [{ x: 0.1, y: 0.25, width: 0.5, height: 0.04 }],
      quote: "Phase estimation circuit architecture overview",
      color: "emerald",
    });
    expect(annResult.asset.annotations).toHaveLength(1);
    expect(annResult.createdNode?.contentMarkdown).toContain(
      `inkade://pdf/${uploaded.document.id}#page=2`,
    );

    // Silent fallback AI page distillation -> creates distilled outline node
    const distilled = await sdk.pdf.distillPage(uploaded.asset.id, { page: 1 });
    expect(distilled.usedFallback).toBe(true);
    expect(distilled.createdNode.contentMarkdown).toContain("Quantum Fourier Transform");

    const updatedNodes = await sdk.outlineNodes.list(uploaded.document.id);
    expect(updatedNodes.length).toBeGreaterThanOrEqual(3);
  });

  test("Omnichannel ingest: private webhook, conditional RSS feed with SSRF guard & Whisper audio", async () => {
    const { baseUrl, instance } = await startPhase44Server();
    const sdk = createInkadeClient({ baseUrl });

    // Private Webhook (public unauthenticated POST + rate limit / token scope)
    const createdWebhook = await sdk.webhooks.create({
      name: "Shortcuts",
      targetSpaceId: asSpaceId(DEFAULT_SPACE_IDS.inbox),
      defaultKind: "clip",
      tags: ["shortcut"],
    });
    expect(createdWebhook.rawToken.startsWith("ink_whk_")).toBe(true);

    const whRes = await fetch(`${baseUrl}${createdWebhook.ingestPath}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: "Captured via Webhook",
        contentMarkdown: "Hello from iOS Shortcuts",
      }),
    });
    expect(whRes.status).toBe(201);
    const whBody = (await whRes.json()) as { readonly document: { readonly title: string } };
    expect(whBody.document.title).toBe("Captured via Webhook");

    // SSRF guard blocks loopback IP on RSS creation
    await expectInkadeError(sdk.rssFeeds.create({ url: "http://127.0.0.1:9999/feed.xml" }), {
      status: 403,
      code: "FORBIDDEN",
    });

    // Mock public external RSS feed with conditional 304 check
    let rssCalls = 0;
    let whisperStatus = 200;
    const outboundUrls: string[] = [];
    instance.services.ingest.setTestTransport({
      allowLocalForTest: true,
      resolveDns: () => Promise.resolve(["93.184.216.34"]),
      fetchFn: (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        outboundUrls.push(url);
        if (url.includes("whisper.local")) {
          if (whisperStatus !== 200) {
            return Promise.resolve(
              new Response("INTERNAL-METADATA-LEAK http://169.254.169.254/latest/meta-data", {
                status: whisperStatus,
                headers: { "content-type": "text/plain" },
              }),
            );
          }
          return Promise.resolve(
            new Response(
              JSON.stringify({
                text: "Decided to adopt Phase 44 architecture.",
                language: "en",
                duration: 4.2,
              }),
              {
                status: 200,
                headers: { "content-type": "application/json" },
              },
            ),
          );
        }
        rssCalls += 1;
        const headers = new Headers(init?.headers);
        if (rssCalls > 1 && headers.get("if-none-match") === '"etag-v1"') {
          return Promise.resolve(new Response(null, { status: 304 }));
        }
        const rssXml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>Engineering Feed</title>
<item><title>Zero Copy Streams</title><link>https://example.org/zero-copy</link><description><![CDATA[<p>Streaming bytes efficiently across workers.</p>]]></description></item>
</channel></rss>`;
        return Promise.resolve(
          new Response(rssXml, {
            status: 200,
            headers: {
              "content-type": "application/rss+xml",
              etag: '"etag-v1"',
            },
          }),
        );
      },
    });

    const feed = await sdk.rssFeeds.create({
      url: "https://example.org/rss.xml",
      targetSpaceId: asSpaceId(DEFAULT_SPACE_IDS.inbox),
    });
    const sync1 = await sdk.rssFeeds.sync(feed.id);
    expect(sync1.createdCount).toBe(1);
    expect(sync1.notModified).toBe(false);

    const sync2 = await sdk.rssFeeds.sync(feed.id);
    expect(sync2.notModified).toBe(true);
    expect(sync2.createdCount).toBe(0);

    // The transcription gateway is server-owned configuration only.
    const whisperApiKey = "sk-whisper-secret-should-never-leak";
    await instance.kernel.workspaceAuth.upsertAiSettings(DEFAULT_WORKSPACE_ID, {
      baseUrl: "https://whisper.local/v1",
      apiKey: whisperApiKey,
    });

    // Audio Whisper upload + transcript to clip document
    const fakeWav = new Blob([new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x00, 0x00])], {
      type: "audio/wav",
    });
    const audioRes = await sdk.ingestAudio.transcribe({
      file: fakeWav,
      filename: "standup.wav",
      target: "clip",
      title: "Standup Voice Memo",
    });
    expect(audioRes.text).toBe("Decided to adopt Phase 44 architecture.");
    expect(audioRes.document?.title).toBe("Standup Voice Memo");

    // A client-supplied `transcriptionEndpoint` must never be honoured: the server-owned
    // gateway is used, no request reaches the client address and the API key stays server-side.
    const hostileForm = new FormData();
    hostileForm.set("file", fakeWav, "hostile.wav");
    hostileForm.set("target", "clip");
    hostileForm.set("transcriptionEndpoint", "http://127.0.0.1:8080/x");
    const hostileRes = await fetch(`${baseUrl}/api/v1/ingest/audio`, {
      method: "POST",
      body: hostileForm,
    });
    expect(hostileRes.status).toBe(201);
    const hostileBody = await hostileRes.text();
    expect(hostileBody).not.toContain(whisperApiKey);
    expect(hostileBody).not.toContain("127.0.0.1:8080");
    expect(outboundUrls.some((url) => url.includes("127.0.0.1:8080"))).toBe(false);
    expect(outboundUrls.filter((url) => url.includes("whisper.local")).length).toBeGreaterThan(0);

    const ipv4MappedForm = new FormData();
    ipv4MappedForm.set("file", fakeWav, "mapped.wav");
    ipv4MappedForm.set("target", "clip");
    ipv4MappedForm.set("transcriptionEndpoint", "http://[::ffff:169.254.169.254]/latest");
    const ipv4MappedRes = await fetch(`${baseUrl}/api/v1/ingest/audio`, {
      method: "POST",
      body: ipv4MappedForm,
    });
    expect(ipv4MappedRes.status).toBe(201);
    expect(outboundUrls.some((url) => url.includes("169.254.169.254"))).toBe(false);

    // Upstream error bodies are never echoed back to the client.
    whisperStatus = 500;
    const gatewayError = await expectInkadeError(
      sdk.ingestAudio.transcribe({ file: fakeWav, filename: "failing.wav", target: "clip" }),
      { messageIncludes: "Transcription gateway returned HTTP 500" },
    );
    expect(gatewayError.message).not.toContain("169.254.169.254");
    expect(gatewayError.message).not.toContain("INTERNAL-METADATA-LEAK");
  });

  test("AI endpoint policy rejects cloud metadata literals even for private loopback gateways", async () => {
    const blocked = [
      "http://[::ffff:169.254.169.254]/v1",
      "http://169.254.169.254/v1",
      "http://[fe80::1]/v1",
      "http://0.0.0.0:11434/v1",
      "http://metadata.google.internal/v1",
    ];
    for (const url of blocked) {
      await expectInkadeError(
        validateAiEndpointUrl(url, {
          allowPrivateLoopback: true,
          resolveDns: () => Promise.resolve(["169.254.169.254"]),
          allowLocalForTest: false,
        }),
        { status: 403, code: "FORBIDDEN" },
      );
    }

    // A private LAN gateway is fail-closed unless the operator explicitly allowlists it.
    await expectInkadeError(
      validateAiEndpointUrl("http://192.168.1.20:11434/v1", {
        allowPrivateLoopback: true,
        resolveDns: () => Promise.resolve(["192.168.1.20"]),
        allowLocalForTest: false,
      }),
      { status: 403, code: "FORBIDDEN" },
    );

    const previousAllowlist = process.env.INKADE_OLLAMA_ALLOWLIST;
    process.env.INKADE_OLLAMA_ALLOWLIST = "http://192.168.1.20:11434";
    try {
      const allowed = await validateAiEndpointUrl("http://192.168.1.20:11434/v1", {
        allowPrivateLoopback: true,
        resolveDns: () => Promise.resolve(["192.168.1.20"]),
        allowLocalForTest: false,
      });
      expect(allowed).toBe("http://192.168.1.20:11434/v1");
    } finally {
      if (previousAllowlist === undefined) delete process.env.INKADE_OLLAMA_ALLOWLIST;
      else process.env.INKADE_OLLAMA_ALLOWLIST = previousAllowlist;
    }
  });

  test("Outliner Mirror bidirectional sync, cycle rejection & AdeThreadBinding preservation", async () => {
    const { baseUrl } = await startPhase44Server();
    const sdk = createInkadeClient({ baseUrl });

    const docA = await sdk.documents.create({
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.inbox),
      kind: "outline",
      title: "Project Plan",
    });
    const docB = await sdk.documents.create({
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      kind: "outline",
      title: "Weekly Sprint",
    });

    const nodeA = await sdk.outlineNodes.create({
      documentId: docA.id,
      parentNodeId: null,
      contentMarkdown: "Deploy multi-region SQLite replication",
      checked: false,
    });

    const bindingA = await sdk.threadBindings.upsert({
      target: { entityType: "outline_node", entityId: nodeA.id },
      anchor: { documentId: docA.id, nodeId: nodeA.id },
      adeKind: "bb",
      externalThreadId: "thr_mirror_source",
      title: "Replication thread",
      status: "running",
    });

    const mirrored = await sdk.outlineNodes.mirror(nodeA.id, {
      targetDocumentId: docB.id,
      parentNodeId: null,
    });
    expect(mirrored.node.mirrorOfNodeId).toBe(nodeA.id);
    expect(mirrored.node.id).not.toBe(nodeA.id);
    expect(mirrored.node.contentMarkdown).toBe("Deploy multi-region SQLite replication");

    // Mutate mirror node in docB -> bidirectional sync propagates to canonical node in docA while preserving binding
    await sdk.outlineNodes.update(mirrored.node.id, {
      contentMarkdown: "Deploy multi-region SQLite replication [verified]",
      checked: true,
    });

    const refreshedDocANodes = await sdk.outlineNodes.list(docA.id);
    const updatedNodeA = refreshedDocANodes.find((n) => n.id === nodeA.id);
    expect(updatedNodeA?.contentMarkdown).toBe(
      "Deploy multi-region SQLite replication [verified]",
    );
    expect(updatedNodeA?.checked).toBe(true);

    const bindingsAfterSync = await sdk.threadBindings.list({
      targetType: "outline_node",
      targetId: nodeA.id,
    });
    expect(
      bindingsAfterSync.some(
        (b) => b.id === bindingA.id && b.target.entityType === "outline_node" && b.target.entityId === nodeA.id,
      ),
    ).toBe(true);

    // Self-mirror cycle is rejected cleanly
    await expectInkadeError(
      sdk.outlineNodes.update(nodeA.id, { mirrorOfNodeId: mirrored.node.id }),
      { status: 422, code: "INVALID_PARENT_CYCLE" },
    );

    // Cross-workspace outline node search finds mirrored & canonical nodes
    const searchMatches = await sdk.outlineNodes.search("SQLite replication", 10);
    expect(searchMatches.length).toBeGreaterThanOrEqual(2);
  });

  test("same-document mirror sibling reflects synced content and checked state immediately in batchMutate response", async () => {
    const { baseUrl } = await startPhase44Server();
    const sdk = createInkadeClient({ baseUrl });

    const doc = await sdk.documents.create({
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.inbox),
      kind: "outline",
      title: "Same-Doc Mirror Board",
    });

    const canonical = await sdk.outlineNodes.create({
      documentId: doc.id,
      parentNodeId: null,
      contentMarkdown: "Initial task copy",
      checked: false,
    });

    const mirrorRes = await sdk.outlineNodes.mirror(canonical.id, {
      targetDocumentId: doc.id,
      parentNodeId: null,
    });

    const batchRes = await sdk.outlineNodes.batch({
      documentId: doc.id,
      operations: [
        {
          op: "update",
          nodeId: canonical.id,
          contentMarkdown: "Updated task copy",
          checked: true,
        },
      ],
    });

    const returnedCanonical = batchRes.nodes.find((n) => n.id === canonical.id);
    const returnedMirror = batchRes.nodes.find((n) => n.id === mirrorRes.node.id);
    expect(returnedCanonical?.contentMarkdown).toBe("Updated task copy");
    expect(returnedCanonical?.checked).toBe(true);
    expect(returnedMirror?.contentMarkdown).toBe("Updated task copy");
    expect(returnedMirror?.checked).toBe(true);
  });
});

describe("V6 Phase 44: PDF & ingest writes defer their side effects to post-commit", () => {
  const entityEvents = (events: readonly PublishableInkadeEvent[]) =>
    events.flatMap((event) => (event.type === "entity.changed" ? [event.payload] : []));

  test("one committed PDF workspace yields exactly 1 reindex + 1 document frame, and annotation edits defer their asset frame", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-pdf-postcommit-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const queue = createPostCommitQueue();
    const ctx = createExecutionContext({ transport: "rest", postCommit: queue });

    const published: PublishableInkadeEvent[] = [];
    instance.sseHub.onPublish((event) => published.push(event));

    const uploaded = await instance.services.pdf.uploadPdfWorkspace(
      owner,
      {
        filename: "deferred.pdf",
        mimeType: "application/pdf",
        bytes: buildMinimalPdfBytes(["Deferred side effect page one."]),
        spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
        title: "Deferred PDF",
      },
      ctx,
    );

    // Nothing flushed yet: the queue owns every document/asset frame and the reindex trigger.
    expect(queue.pendingCounts().documentIndexes).toBe(1);
    expect(queue.pendingCounts().sseEvents).toBeGreaterThanOrEqual(2);
    // The attachment blob write owns its own transaction and publishes its own bind frame; the
    // document/asset frames themselves must not have escaped yet.
    expect(
      entityEvents(published).filter((p) => p.entity === "document" && p.action === "created"),
    ).toHaveLength(0);
    expect(entityEvents(published).filter((p) => p.entity === "document_asset")).toHaveLength(0);

    published.length = 0;
    const reindexed: string[] = [];
    await queue.flush({
      syncAudit: instance.kernel.syncAudit,
      publish: (event) => {
        published.push(event);
      },
      onDocumentChanged: (_workspaceId, documentId) => {
        reindexed.push(documentId);
      },
    });

    expect(reindexed).toEqual([uploaded.document.id]);
    const payloads = entityEvents(published);
    expect(
      payloads.filter((p) => p.entity === "document" && p.action === "created"),
    ).toHaveLength(1);
    expect(payloads.filter((p) => p.entity === "document_asset")).toHaveLength(1);

    // Annotation writes carry a PDF-specific frame that must also wait for the commit.
    const annotationQueue = createPostCommitQueue();
    const annotationCtx = createExecutionContext({
      transport: "rest",
      postCommit: annotationQueue,
    });
    const annotation = await instance.services.pdf.createAnnotation(
      owner,
      uploaded.asset.id,
      {
        page: 1,
        rects: [{ x: 0.1, y: 0.2, width: 0.4, height: 0.04 }],
        quote: "Deferred side effect page one.",
      },
      annotationCtx,
    );
    const patched = await instance.services.pdf.updateAnnotation(
      owner,
      uploaded.asset.id,
      annotation.annotation.id,
      { color: "emerald" },
      annotationCtx,
    );
    expect(patched.annotations[0]?.color).toBe("emerald");

    const annotationEvents: PublishableInkadeEvent[] = [];
    instance.sseHub.onPublish((event) => annotationEvents.push(event));
    annotationEvents.length = 0;
    await annotationQueue.flush({
      syncAudit: instance.kernel.syncAudit,
      publish: (event) => {
        annotationEvents.push(event);
      },
    });
    expect(
      entityEvents(annotationEvents).filter((p) => p.entity === "document_asset"),
    ).toHaveLength(2);
  });

  test("feed and webhook writes defer their frames, and the lock-free feed URL guard rejects metadata endpoints", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-ingest-postcommit-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();

    // Lock-free URL guard: no DNS lookup, no write lock, cloud metadata stays blocked.
    await expectInkadeError(
      instance.services.ingest.validateFeedUrl("http://169.254.169.254/latest/meta-data/"),
      { code: "FORBIDDEN" },
    );

    const queue = createPostCommitQueue();
    const ctx = createExecutionContext({ transport: "rest", postCommit: queue });

    const published: PublishableInkadeEvent[] = [];
    instance.sseHub.onPublish((event) => published.push(event));

    const feed = await instance.services.ingest.createFeed(
      owner,
      { url: "https://feeds.example.com/rss.xml", targetSpaceId: asSpaceId(DEFAULT_SPACE_IDS.inbox) },
      ctx,
      { skipUrlValidation: true },
    );
    expect(feed.targetSpaceId).toBe(DEFAULT_SPACE_IDS.inbox);
    expect(queue.pendingCounts().sseEvents).toBe(1);

    const webhook = await instance.services.ingest.createWebhook(
      owner,
      { name: "Deferred hook", targetSpaceId: asSpaceId(DEFAULT_SPACE_IDS.inbox) },
      ctx,
    );
    expect(queue.pendingCounts().sseEvents).toBe(2);
    await instance.services.ingest.deleteWebhook(owner, webhook.webhook.id, ctx);
    expect(queue.pendingCounts().sseEvents).toBe(3);
    // Nothing reached subscribers while the write was still uncommitted.
    expect(published).toHaveLength(0);

    await queue.flush({
      syncAudit: instance.kernel.syncAudit,
      publish: (event) => {
        published.push(event);
      },
    });

    const payloads = entityEvents(published);
    expect(payloads.filter((p) => p.entity === "rss_feed" && p.action === "created")).toHaveLength(1);
    expect(
      payloads.filter((p) => p.entity === "ingest_webhook" && p.action === "created"),
    ).toHaveLength(1);
    const deleted = payloads.filter(
      (p) => p.entity === "ingest_webhook" && p.action === "deleted",
    );
    expect(deleted).toHaveLength(1);
    // A deleted webhook is workspace-scoped, never space-scoped.
    expect(published.some((e) => e.type === "entity.changed" && e.spaceId === null)).toBe(true);
  });
});
