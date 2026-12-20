import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { zipSync } from "fflate";
import {
  asUserId,
  INKADE_ERROR_CODES,
  isInkadeError,
  manageCommentStrictSchema,
  manageEntityLinkStrictSchema,
  manageObjectStrictSchema,
  manageObjectTypeStrictSchema,
  manageProjectStrictSchema,
  manageTaskStrictSchema,
  manageThreadBindingStrictSchema,
  parseDocumentOnce,
  resolveScopeForWorkspaceRole,
  upsertDocumentArtifactStrictSchema,
  type InkadeEvent,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeApp } from "../app.ts";
import type { Principal } from "../types.ts";

interface ProbeResult {
  readonly control: boolean;
  readonly checks: Record<string, boolean>;
}

function makeOwner(): Principal {
  const userId = asUserId("usr_local_owner");
  return {
    kind: "user",
    userId,
    workspaceId: DEFAULT_WORKSPACE_ID,
    workspaceRole: "owner",
    scope: resolveScopeForWorkspaceRole("owner"),
    actorType: "human",
    actorId: userId,
  };
}

function makeMinimalZipFile(): File {
  const bytes = zipSync({
    "note.md": new TextEncoder().encode("---\ntitle: Input Probe\nkind: article\n---\n\nbody\n"),
  });
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new File([copy], "probe.zip", { type: "application/zip" });
}

function makeMinimalPdfFile(): File {
  const content = "%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n";
  return new File([content], "probe.pdf", { type: "application/pdf" });
}

async function isValidation400(res: Response): Promise<boolean> {
  if (res.status !== 400) return false;
  const body = (await res.json()) as { readonly error?: { readonly code?: string } };
  return body.error?.code === "VALIDATION_ERROR";
}

function checkMcpActionStrictUnions(): boolean {
  const cases: readonly boolean[] = [
    manageTaskStrictSchema.safeParse({ action: "create", spaceId: "research", title: "Ok" }).success,
    !manageTaskStrictSchema.safeParse({ action: "create", spaceId: "research" }).success,
    !manageTaskStrictSchema.safeParse({ action: "update" }).success,
    manageEntityLinkStrictSchema.safeParse({
      action: "create",
      srcType: "document",
      srcId: "doc_1",
      dstType: "task",
      dstId: "tsk_1",
    }).success,
    !manageEntityLinkStrictSchema.safeParse({
      action: "create",
      srcType: "document",
      srcId: "doc_1",
      dstType: "task",
    }).success,
    manageObjectTypeStrictSchema.safeParse({
      action: "create",
      typeId: "custom:probe_item",
      name: "Probe",
      pluralName: "Probes",
    }).success,
    !manageObjectTypeStrictSchema.safeParse({ action: "get" }).success,
    manageObjectStrictSchema.safeParse({ action: "create", typeId: "custom:probe_item", title: "One" }).success,
    !manageObjectStrictSchema.safeParse({ action: "trash" }).success,
    manageCommentStrictSchema.safeParse({
      action: "create",
      targetType: "document",
      targetId: "doc_1",
      bodyMarkdown: "Note",
    }).success,
    !manageCommentStrictSchema.safeParse({
      action: "create",
      targetType: "document",
      targetId: "doc_1",
      anchorKind: "text_quote",
    }).success,
    manageProjectStrictSchema.safeParse({ action: "create", spaceId: "research", name: "P" }).success,
    !manageProjectStrictSchema.safeParse({ action: "delete_milestone" }).success,
    manageThreadBindingStrictSchema.safeParse({
      action: "bind",
      targetType: "document",
      targetId: "doc_1",
      externalThreadId: "ext_1",
      title: "Thread",
    }).success,
    !manageThreadBindingStrictSchema.safeParse({
      action: "update",
      bindingId: "bnd_1",
      cancelRequestedAt: "not-iso",
    }).success,
    upsertDocumentArtifactStrictSchema.safeParse({
      artifactId: "art_1",
      ifMatchSha256: "abc",
      title: "Next",
    }).success,
    !upsertDocumentArtifactStrictSchema.safeParse({ artifactId: "art_1" }).success,
  ];
  return cases.every(Boolean);
}

async function checkEditorHostSingleParseAuthFirst(): Promise<boolean> {
  const repoRoot = resolve(import.meta.dirname, "../../../..");
  const proc = Bun.spawn(
    [
      "bun",
      "test",
      "packages/editor-host/src/bridge-contract.test.ts",
      "-t",
      "unauthenticated messages run zero parseMobileHostMessage",
    ],
    {
      cwd: repoRoot,
      stdout: "ignore",
      stderr: "ignore",
    },
  );
  const timer = setTimeout(() => {
    proc.kill();
  }, 15_000);
  try {
    return (await proc.exited) === 0;
  } finally {
    clearTimeout(timer);
  }
}

async function callMcp(
  instance: ReturnType<typeof createInkadeApp>,
  token: string,
  name: string,
  args: Record<string, unknown>,
) {
  const res = await instance.fetch(
    new Request("http://inkade.test/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    }),
  );
  const body = (await res.json()) as {
    readonly result?: { readonly isError?: boolean; readonly content?: readonly { readonly text?: string }[] };
  };
  const firstText = body.result?.content?.[0]?.text;
  return {
    status: res.status,
    isError: body.result?.isError === true,
    text: typeof firstText === "string" ? firstText : "",
  };
}

async function withIsolatedApp<T>(
  dir: string,
  run: (instance: ReturnType<typeof createInkadeApp>) => Promise<T>,
): Promise<T> {
  const dataDir = join(dir, `input-boundary-${randomUUID().slice(0, 8)}`);
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const instance = createInkadeApp({
    dbPath: join(dataDir, "probe.sqlite"),
    dataDir,
    localAutoAuth: true,
    seedMode: "structure_only",
    authSecret: randomUUID(),
    basePath: "",
  });
  try {
    await instance.ready;
    return await run(instance);
  } finally {
    await instance.shutdown();
  }
}

/**
 * Isolated runtime probe verifying the B2 input boundary invariants across MCP, REST multipart,
 * VerifiedParsedDocument integrity, lock-free section patching, and editor-host auth-first parsing.
 */
export async function verifyInputBoundary(dir: string): Promise<ProbeResult> {
  return withIsolatedApp(dir, async (instance) => {
    const owner = makeOwner();
    const doc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Input Boundary Control",
      contentMarkdown: "## Section A\n\nOriginal paragraph.\n",
    });
    const token = await instance.services.token.createToken(owner, {
      name: "input-boundary-probe",
      scope: { permission: "write", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
    });

    // Positive control: valid MCP read works.
    const controlRead = await callMcp(instance, token.rawToken, "get_document", {
      documentId: doc.id,
      responseFormat: "concise",
    });
    const control = controlRead.status === 200 && !controlRead.isError;
    if (!control) {
      return { control: false, checks: {} };
    }

    // 1. mcpInvalidArgsNoTargetOracle
    const events: InkadeEvent[] = [];
    const unlisten = instance.sseHub.onPublish((event) => {
      events.push(event);
    });
    const invalidMcp = await callMcp(instance, token.rawToken, "upsert_document_artifact", {
      documentId: doc.id,
    });
    unlisten();
    const startedEvents = events.filter((e) => e.type === "agent.tool.started");
    const finishedEvents = events.filter((e) => e.type === "agent.tool.finished");
    const mcpInvalidArgsNoTargetOracle =
      invalidMcp.isError &&
      invalidMcp.text.includes("VALIDATION_ERROR") &&
      startedEvents.length === 0 &&
      finishedEvents.every((e) => e.spaceId === null && e.documentId === undefined && e.entityId === undefined);

    // 2. mcpActionStrictUnions
    const mcpActionStrictUnions = checkMcpActionStrictUnions();

    // 3. multipartInvalidFieldsReturn400Not500
    const docsBefore = (
      await instance.kernel.proseTree.listDocumentSummaries(owner.workspaceId, {
        includeTrashed: true,
        limit: null,
      })
    ).length;
    const attachmentsBefore = (await instance.kernel.blob.listAttachments(owner.workspaceId)).length;
    const assetsBefore = (await instance.kernel.blob.listDocumentAssets(owner.workspaceId)).length;

    const badAtt = new FormData();
    badAtt.set("file", new File(["x"], "a.txt", { type: "text/plain" }));
    badAtt.set("entityType", "invalid_type");
    badAtt.set("entityId", doc.id);
    const badAudio = new FormData();
    badAudio.set("file", new File(["a"], "memo.webm", { type: "audio/webm" }));
    badAudio.set("captureOriginUrl", "https://inkade.test/note");
    const badImportPreview = new FormData();
    badImportPreview.set("format", "obsidian");
    badImportPreview.set("conflictPolicy", "invalid_policy");
    badImportPreview.set("file", makeMinimalZipFile());
    const badImportCommit = new FormData();
    badImportCommit.set("format", "obsidian");
    badImportCommit.set("targetSpaceId", "bad_space_id");
    badImportCommit.set("file", makeMinimalZipFile());
    const badPdf = new FormData();
    badPdf.set("file", makeMinimalPdfFile());
    badPdf.set("spaceId", "bad_space_id");

    const multipartChecks = await Promise.all([
      isValidation400(
        await instance.app.request("/api/v1/attachments", { method: "POST", body: badAtt }),
      ),
      isValidation400(
        await instance.app.request("/api/v1/ingest/audio", { method: "POST", body: badAudio }),
      ),
      isValidation400(
        await instance.app.request("/api/v1/import/preview", {
          method: "POST",
          body: badImportPreview,
        }),
      ),
      isValidation400(
        await instance.app.request("/api/v1/import/commit", {
          method: "POST",
          body: badImportCommit,
        }),
      ),
      isValidation400(
        await instance.app.request("/api/v1/pdf/upload", { method: "POST", body: badPdf }),
      ),
    ]);
    const docsAfterMultipart = (
      await instance.kernel.proseTree.listDocumentSummaries(owner.workspaceId, {
        includeTrashed: true,
        limit: null,
      })
    ).length;
    const multipartInvalidFieldsReturn400Not500 =
      multipartChecks.every(Boolean) &&
      docsAfterMultipart === docsBefore &&
      (await instance.kernel.blob.listAttachments(owner.workspaceId)).length === attachmentsBefore &&
      (await instance.kernel.blob.listDocumentAssets(owner.workspaceId)).length === assetsBefore;

    // 4. updateDocumentMismatchedParsedRejected
    let mismatchRejected = false;
    try {
      await instance.services.document.updateDocument(
        owner,
        doc.id,
        { contentMarkdown: "Intended A" },
        undefined,
        { markdown: "Different B", parsed: parseDocumentOnce("Different B") },
      );
    } catch (error) {
      mismatchRejected = isInkadeError(error) && error.code === INKADE_ERROR_CODES.byKey.InternalError;
    }
    const afterMismatch = await instance.services.document.getDocument(owner, doc.id);
    const updateDocumentMismatchedParsedRejected =
      mismatchRejected && afterMismatch.version === doc.version;

    // 5. mcpPatchDocumentSectionLockFree
    const prepareInTx: boolean[] = [];
    const origPrepare = instance.services.document.preparePatchDocumentSection.bind(
      instance.services.document,
    );
    instance.services.document.preparePatchDocumentSection = (p, id, input) => {
      prepareInTx.push(instance.kernel.tx.isInTransaction());
      return origPrepare(p, id, input);
    };
    const patchRes = await callMcp(instance, token.rawToken, "patch_document_section", {
      documentId: doc.id,
      headingPath: "Section A",
      mode: "replace",
      markdown: "Patched via lock-free MCP split.",
    });
    const afterPatch = await instance.services.document.getDocument(owner, doc.id);
    const mcpPatchDocumentSectionLockFree =
      patchRes.status === 200 &&
      !patchRes.isError &&
      prepareInTx.length === 1 &&
      prepareInTx[0] === false &&
      afterPatch.contentMarkdown.includes("Patched via lock-free MCP split.") &&
      afterPatch.version === doc.version + 1;

    // 6. editorHostSingleParseAuthFirst
    const editorHostSingleParseAuthFirst = await checkEditorHostSingleParseAuthFirst();

    return {
      control: true,
      checks: {
        mcpInvalidArgsNoTargetOracle,
        mcpActionStrictUnions,
        multipartInvalidFieldsReturn400Not500,
        updateDocumentMismatchedParsedRejected,
        mcpPatchDocumentSectionLockFree,
        editorHostSingleParseAuthFirst,
      },
    };
  });
}
