import { describe, expect, test } from "bun:test";
import { asSpaceId } from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import {
  expectInkadeError,
  registerAutoCleanup,
  startTestServer,
} from "../../test/harness.ts";

registerAutoCleanup();

async function createScopedClient(
  baseUrl: string,
  ownerClient: ReturnType<typeof createInkadeClient>,
  input: {
    readonly name: string;
    readonly permission: "read" | "append" | "write" | "admin";
    readonly spaceIds: "*" | readonly ReturnType<typeof asSpaceId>[];
    readonly allowedEntityTypes?: readonly ("*" | "space" | "document" | "task" | "project" | "entity_link")[] | undefined;
    readonly tagAllowlist?: readonly string[] | undefined;
  },
): Promise<ReturnType<typeof createInkadeClient>> {
  const created = await ownerClient.tokens.create({
    name: input.name,
    scope: {
      permission: input.permission,
      spaceIds: input.spaceIds === "*" ? "*" : [...input.spaceIds],
      ...(input.allowedEntityTypes ? { allowedEntityTypes: [...input.allowedEntityTypes] } : {}),
      ...(input.tagAllowlist ? { tagAllowlist: [...input.tagAllowlist] } : {}),
      includeDescendants: true,
      denyHardDelete: true,
    },
  });
  return createInkadeClient({ baseUrl, token: created.rawToken });
}

describe("X4 capture source metadata and desktop handoff HTTP routes", () => {
  test("validates controlled captureSource metadata on documents and audio ingest, and supports SQL captureOriginGroup filtering with 6-mouth scope isolation", async () => {
    const harness = await startTestServer({ prefix: "inkade-x4-cap-", inMemory: true });
    const owner = createInkadeClient({ baseUrl: harness.baseUrl });

    const badCreate = await fetch(`${harness.baseUrl}/api/v1/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        spaceId: DEFAULT_SPACE_IDS.inbox,
        kind: "article",
        title: "Spoofed capture source",
        sourceMeta: { captureSource: "unknown_mobile" },
      }),
    });
    expect(badCreate.status).toBe(400);

    const unsafeUrlCreate = await fetch(`${harness.baseUrl}/api/v1/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        spaceId: DEFAULT_SPACE_IDS.inbox,
        kind: "clip",
        title: "Unsafe origin url",
        sourceMeta: {
          captureSource: "mobile_share",
          captureOriginUrl: "javascript:alert(1)",
        },
      }),
    });
    expect(unsafeUrlCreate.status).toBe(400);

    const mobileQuickDoc = await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "Mobile Idea Note",
      contentMarkdown: "Captured while commuting",
      tags: ["mobile-test"],
      sourceMeta: {
        captureSource: "mobile_quick",
        captureOriginUrl: "https://inkade.app/spec",
        captureClient: "inkade-mobile/ios",
      },
    });
    expect(mobileQuickDoc.trustTier).toBe("owner_authored");
    expect(mobileQuickDoc.sourceMeta).toMatchObject({
      captureSource: "mobile_quick",
      captureOriginUrl: "https://inkade.app/spec",
      captureClient: "inkade-mobile/ios",
    });

    const restrictedQuickDoc = await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "clip",
      title: "Research Mobile Clip",
      contentMarkdown: "Restricted tag item",
      sourceUrl: "https://inkade.app/research-ref",
      tags: ["secret-tag"],
      sourceMeta: { captureSource: "mobile_share", captureClient: "inkade-mobile/android" },
    });
    expect(restrictedQuickDoc.trustTier).toBe("external_clip");

    await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "clip",
      title: "Desktop Browser Clip",
      contentMarkdown: "Not mobile",
      sourceMeta: { captureSource: "web_clipper", captureClient: "inkade-clipper/chrome" },
    });

    const mobileFiltered = await owner.documents.list({ captureOriginGroup: "mobile" });
    expect(mobileFiltered.map((doc) => doc.id).sort()).toEqual(
      [mobileQuickDoc.id, restrictedQuickDoc.id].sort(),
    );

    const exactFiltered = await owner.documents.list({ captureSource: "mobile_quick" });
    expect(exactFiltered.map((doc) => doc.id)).toEqual([mobileQuickDoc.id]);

    const conflictFiltered = await owner.documents.list({
      captureSource: "web_clipper",
      captureOriginGroup: "mobile",
    });
    expect(conflictFiltered).toEqual([]);

    const scopedReader = await createScopedClient(harness.baseUrl, owner, {
      name: "inbox-mobile-reader",
      permission: "read",
      spaceIds: [DEFAULT_SPACE_IDS.inbox],
    });
    const scopedMobileDocs = await scopedReader.documents.list({ captureOriginGroup: "mobile" });
    expect(scopedMobileDocs.map((doc) => doc.id)).toEqual([mobileQuickDoc.id]);

    // Audio ingest controlled captureSource (reject invalid & preserve valid on JSON + multipart)
    harness.instance.services.ingest.setTestTransport({
      allowLocalForTest: true,
      resolveDns: () => Promise.resolve(["93.184.216.34"]),
      fetchFn: () =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              text: "Captured voice reminder",
              language: "en",
              duration: 4.2,
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        ),
    });
    await harness.instance.kernel.workspaceAuth.upsertAiSettings(DEFAULT_WORKSPACE_ID, {
      baseUrl: "https://whisper.local/v1",
      apiKey: "sk-x4-whisper-test",
    });

    const badAudio = await fetch(`${harness.baseUrl}/api/v1/ingest/audio`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        filename: "memo.webm",
        mimeType: "audio/webm",
        contentBase64: Buffer.from("fake-audio").toString("base64"),
        captureClient: "inkade-mobile/ios",
      }),
    });
    expect(badAudio.status).toBe(400);

    const audioResult = await owner.ingestAudio.transcribe({
      filename: "voice-capture.webm",
      mimeType: "audio/webm",
      contentBase64: Buffer.from("fake-audio-payload").toString("base64"),
      mode: "merge_notes",
      userNotesMarkdown: "- Action point from voice capture",
      spaceId: DEFAULT_SPACE_IDS.inbox,
      captureSource: "mobile_voice",
      captureClient: "inkade-mobile/ios",
    });
    expect(audioResult.document?.sourceMeta).toMatchObject({
      ingestChannel: "audio",
      captureSource: "mobile_voice",
      captureClient: "inkade-mobile/ios",
    });

    const multipartAudioResult = await owner.ingestAudio.transcribe({
      file: new Blob(["fake-multipart-audio"], { type: "audio/webm" }),
      filename: "voice-multipart.webm",
      spaceId: DEFAULT_SPACE_IDS.inbox,
      captureSource: "mobile_voice",
      captureClient: "inkade-mobile/android",
    });
    expect(multipartAudioResult.document?.sourceMeta).toMatchObject({
      ingestChannel: "audio",
      captureSource: "mobile_voice",
      captureClient: "inkade-mobile/android",
    });

    const badClip = await fetch(`${harness.baseUrl}/api/v1/clips/ingest-url`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: "https://inkade.app/shared",
        captureOriginUrl: "javascript:alert(1)",
        captureClient: "inkade-mobile/ios",
      }),
    });
    expect(badClip.status).toBe(400);
  });

  test("POST /api/v1/documents/:id/handoff atomically executes move_to_target, convert_to_article, append_to_outline, and enforces optimistic locking & scopes", async () => {
    const harness = await startTestServer({ prefix: "inkade-x4-handoff-", inMemory: true });
    const owner = createInkadeClient({ baseUrl: harness.baseUrl });

    const project = await owner.projects.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      name: "Mobile Handoff Project",
    });
    const targetOutline = await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Architecture Inbox Notes",
      contentMarkdown: "",
    });

    const noteForMove = await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "Moveable Note",
      contentMarkdown: "Key bullet points",
      sourceMeta: { captureSource: "mobile_quick", captureClient: "inkade-mobile/ios" },
    });

    // Stale expectedVersion fails closed with 409 CONFLICT
    const staleErr = await expectInkadeError(
      owner.documents.handoff(noteForMove.id, {
        action: "move_to_target",
        targetSpaceId: DEFAULT_SPACE_IDS.research,
        targetProjectId: project.id,
        expectedVersion: noteForMove.version + 99,
      }),
      { status: 409, code: "CONFLICT" },
    );
    expect(staleErr.code).toBe("CONFLICT");

    const moved = await owner.documents.handoff(noteForMove.id, {
      action: "move_to_target",
      targetSpaceId: DEFAULT_SPACE_IDS.research,
      targetProjectId: project.id,
      expectedVersion: noteForMove.version,
    });
    expect(moved.action).toBe("move_to_target");
    expect(moved.sourceDocument.spaceId).toBe(DEFAULT_SPACE_IDS.research);
    expect(moved.sourceDocument.triage?.archived).toBe(true);
    expect(moved.projectLink?.dstId).toBe(project.id);
    expect(moved.projectLink?.dstType).toBe("project");

    // Convert mobile clip to article while preserving captureSource provenance & derived_from link
    const clipForArticle = await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "clip",
      title: "Design Note Clip",
      contentMarkdown: "Captured article snippet",
      sourceUrl: "https://inkade.app/clip-origin",
      sourceMeta: {
        captureSource: "mobile_share",
        captureOriginUrl: "https://inkade.app/clip-origin",
        captureClient: "inkade-mobile/ios",
      },
    });
    const converted = await owner.documents.handoff(clipForArticle.id, {
      action: "convert_to_article",
      targetSpaceId: DEFAULT_SPACE_IDS.research,
      targetProjectId: project.id,
      expectedVersion: clipForArticle.version,
    });
    expect(converted.action).toBe("convert_to_article");
    expect(converted.sourceDocument.trashedAt).not.toBeNull();
    expect(converted.targetDocument?.kind).toBe("article");
    expect(converted.targetDocument?.spaceId).toBe(DEFAULT_SPACE_IDS.research);
    expect(converted.targetDocument?.sourceMeta).toMatchObject({
      captureSource: "mobile_share",
      captureOriginUrl: "https://inkade.app/clip-origin",
      captureClient: "inkade-mobile/ios",
    });
    expect(converted.sourceLink?.relationKind).toBe("derived_from");
    expect(converted.projectLink?.dstId).toBe(project.id);

    // Append captured item to target outline document
    const clipForOutline = await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "clip",
      title: "Outline Reference",
      contentMarkdown: "Concise excerpt from mobile capture",
      sourceUrl: "https://inkade.app/outline-src",
      sourceMeta: { captureSource: "mobile_quick", captureClient: "inkade-mobile/android" },
    });
    const appended = await owner.documents.handoff(clipForOutline.id, {
      action: "append_to_outline",
      targetOutlineDocumentId: targetOutline.id,
      expectedVersion: clipForOutline.version,
    });
    expect(appended.action).toBe("append_to_outline");
    expect(appended.createdNode?.documentId).toBe(targetOutline.id);
    expect(appended.createdNode?.contentMarkdown).toContain(`[[doc:${clipForOutline.id}]]`);
    expect(appended.sourceDocument.triage?.archived).toBe(true);
    expect(appended.sourceLink?.dstType).toBe("outline_node");

    // Non-outline target rejects cleanly with 400 VALIDATION_ERROR
    await expectInkadeError(
      owner.documents.handoff(noteForMove.id, {
        action: "append_to_outline",
        targetOutlineDocumentId: moved.sourceDocument.id,
      }),
      { status: 400 },
    );

    // Read-only / out-of-scope token cannot hand off documents
    const readOnlyClient = await createScopedClient(harness.baseUrl, owner, {
      name: "read-only-handoff",
      permission: "read",
      spaceIds: "*",
    });
    await expectInkadeError(
      readOnlyClient.documents.handoff(noteForMove.id, {
        action: "move_to_target",
        targetSpaceId: DEFAULT_SPACE_IDS.research,
      }),
      { status: 403 },
    );

    const inboxOnlyWriter = await createScopedClient(harness.baseUrl, owner, {
      name: "inbox-only-writer",
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.inbox],
    });
    await expectInkadeError(
      inboxOnlyWriter.documents.handoff(noteForMove.id, {
        action: "move_to_target",
        targetSpaceId: DEFAULT_SPACE_IDS.inbox,
      }),
      { status: 404 },
    );

    // fnd_812fd625: append_to_outline MUST enforce tagAllowlist on title & excerpt, reconcile inline blobs, and record outline audit
    const taggedOutline = await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Scoped Outline Target #allowed",
      contentMarkdown: "",
      tags: ["allowed"],
    });
    const cleanSourceClip = await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "clip",
      title: "Safe Clip #allowed",
      contentMarkdown: "Safe excerpt content",
      tags: ["allowed"],
    });
    const secretExcerptClip = await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "clip",
      title: "Clip With Secret Excerpt #allowed",
      contentMarkdown: "Excerpt injects #secret",
      tags: ["allowed"],
    });
    const tagScopedWriter = await createScopedClient(harness.baseUrl, owner, {
      name: "tag-scoped-handoff-writer",
      permission: "write",
      spaceIds: "*",
      tagAllowlist: ["allowed"],
    });

    await expectInkadeError(
      tagScopedWriter.documents.handoff(cleanSourceClip.id, {
        action: "append_to_outline",
        targetOutlineDocumentId: taggedOutline.id,
        title: "Injected #secret",
        expectedVersion: cleanSourceClip.version,
      }),
      { status: 403 },
    );
    await expectInkadeError(
      tagScopedWriter.documents.handoff(secretExcerptClip.id, {
        action: "append_to_outline",
        targetOutlineDocumentId: taggedOutline.id,
        title: "Safe Title #allowed",
        expectedVersion: secretExcerptClip.version,
      }),
      { status: 403 },
    );

    const outlineAfterRejected = await owner.documents.get(taggedOutline.id);
    expect(outlineAfterRejected.tags).toEqual(["allowed"]);
    expect(await harness.instance.kernel.proseTree.listOutlineNodes(taggedOutline.id)).toEqual([]);

    const uploadedInline = await owner.attachments.upload({
      documentId: cleanSourceClip.id,
      filename: "handoff-inline.png",
      mimeType: "image/png",
      data: new TextEncoder().encode("png-bytes"),
    });
    const allowedAppended = await tagScopedWriter.documents.handoff(cleanSourceClip.id, {
      action: "append_to_outline",
      targetOutlineDocumentId: taggedOutline.id,
      title: `Valid Node ![inline](inkade-attachment://${uploadedInline.attachment.id}) #allowed`,
      expectedVersion: cleanSourceClip.version,
    });
    expect(allowedAppended.action).toBe("append_to_outline");
    expect(allowedAppended.createdNode?.id).toBeDefined();
    const outlineAfterAllowed = await owner.documents.get(taggedOutline.id);
    expect(outlineAfterAllowed.tags).toEqual(["allowed"]);
    const nodeBlobs = await harness.instance.kernel.blob.listObjectBlobsByBlobIds(
      DEFAULT_WORKSPACE_ID,
      [uploadedInline.attachment.id],
    );
    expect(
      nodeBlobs.some(
        (binding) =>
          binding.objectType === "outline_node" &&
          String(binding.objectId) === String(allowedAppended.createdNode!.id) &&
          binding.blobId === uploadedInline.attachment.id,
      ),
    ).toBe(true);
    const auditLogs = await owner.auditLogs.list({ limit: 20 });
    expect(
      auditLogs.some(
        (entry) =>
          entry.action === "handoff_document" &&
          entry.summary?.includes("Archived captured item after outline handoff") === true,
      ),
    ).toBe(true);
    const keepSourceAppend = await tagScopedWriter.documents.handoff(cleanSourceClip.id, {
      action: "append_to_outline",
      targetOutlineDocumentId: taggedOutline.id,
      title: "Second Allowed Node #allowed",
      markArchived: false,
      expectedVersion: allowedAppended.sourceDocument.version,
    });
    const logsAfterKeepSource = await owner.auditLogs.list({ limit: 20 });
    expect(
      logsAfterKeepSource.some(
        (entry) =>
          entry.action === "handoff_document" &&
          entry.summary?.includes(`Append outline node ${keepSourceAppend.createdNode!.id}`) === true,
      ),
    ).toBe(true);
  });

  test("append_to_outline fails closed with FORBIDDEN when token lacks entity_link write on the source document space", async () => {
    const harness = await startTestServer({ prefix: "inkade-x4-handoff-link-scope-", inMemory: true });
    const owner = createInkadeClient({ baseUrl: harness.baseUrl });
    const project = await owner.projects.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      name: "Scoped Handoff Project",
    });
    const targetOutline = await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Scoped Outline Target",
      contentMarkdown: "",
    });
    const sourceClip = await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "clip",
      title: "Scoped Source Clip",
      contentMarkdown: "Source excerpt",
    });
    // Can read/write documents in both spaces and read the target project, but cannot create
    // entity_link rows (no entity_link in allowedEntityTypes). append_to_outline must fail closed
    // before mutating the outline or creating any project link.
    const documentOnlyWriter = await createScopedClient(harness.baseUrl, owner, {
      name: "document-only-handoff-writer",
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.inbox, DEFAULT_SPACE_IDS.research],
      allowedEntityTypes: ["space", "document", "project"],
    });
    await expectInkadeError(
      documentOnlyWriter.documents.handoff(sourceClip.id, {
        action: "append_to_outline",
        targetOutlineDocumentId: targetOutline.id,
        targetSpaceId: DEFAULT_SPACE_IDS.research,
        targetProjectId: project.id,
        expectedVersion: sourceClip.version,
      }),
      { status: 403, code: "FORBIDDEN" },
    );
    expect(await harness.instance.kernel.proseTree.listOutlineNodes(targetOutline.id)).toEqual([]);
    const sourceLinks = await harness.instance.kernel.object.listOutgoingLinks(
      DEFAULT_WORKSPACE_ID,
      "document",
      sourceClip.id,
    );
    expect(sourceLinks).toEqual([]);
  });
});
