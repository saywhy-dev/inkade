import { createHash } from "node:crypto";
import { afterEach, describe, expect, test } from "bun:test";
import { zipSync } from "fflate";
import {
  asApiTokenId,
  INKADE_STANDALONE_BLOB_PATH_PREFIX,
  INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH,
  INKADE_WORKSPACE_BACKUP_MANIFEST_PATH,
  INKADE_WORKSPACE_OBJECTS_MANIFEST_PATH,
  serializeMarkdownWithFrontmatter,
  SYNC_MAX_PROTOCOL_VERSION,
  workspaceBackupManifestSchema,
} from "@inkade/core";
import { INLINE_MIGRATION_JOURNAL } from "@inkade/db";
import { createExecutionContext } from "../../application/execution-context.ts";
import { createPostCommitQueue } from "../../application/post-commit.ts";
import { SseHub } from "../../realtime/sse-hub.ts";
import type { Principal } from "../../types.ts";
import { restoreImportedTaskAttachmentBindings } from "./commit/attachments.ts";
import { createImportCommitContext } from "./commit/context.ts";
import { parseObsidianBundle } from "./parsers/obsidian.ts";
import {
  cleanupAllTestServers,
  createTestApp,
  makeOwnerPrincipal,
  registerAutoCleanup,
} from "../../test/harness.ts";

afterEach(cleanupAllTestServers);
registerAutoCleanup();

const encoder = new TextEncoder();
const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

function buildMobileShapedBackupZip(options?: {
  readonly includeDanglingRelation?: boolean;
}): {
  readonly zipBytes: Uint8Array;
  readonly attachmentBytes: Uint8Array;
} {
  const attachmentBytes = encoder.encode("mobile-local-vault-attachment-bytes");
  const attachmentSha = sha256(attachmentBytes);
  const currentJournalIdx =
    INLINE_MIGRATION_JOURNAL.entries[INLINE_MIGRATION_JOURNAL.entries.length - 1]?.idx ?? 3;

  const manifest = workspaceBackupManifestSchema.strict().parse({
    manifestVersion: 1,
    syncProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
    dbSchemaJournalIdx: currentJournalIdx,
    exportedAt: "2026-12-23T01:00:00.000Z",
    completeness: "complete",
  });

  const articleMd = serializeMarkdownWithFrontmatter({
    bodyMarkdown: "# Architecture Guide\n\nOffline content preserved end-to-end.",
    frontmatter: {
      title: "Architecture Guide",
      kind: "article",
      tags: ["guide"],
      aliases: [],
      createdAt: "2026-12-22T10:00:00.000Z",
      updatedAt: "2026-12-22T12:00:00.000Z",
    },
  });
  const outlineMd = serializeMarkdownWithFrontmatter({
    bodyMarkdown: "- Root item\n  - Child item",
    frontmatter: {
      title: "Roadmap",
      kind: "outline",
      tags: [],
      aliases: [],
      createdAt: "2026-12-22T10:00:00.000Z",
      updatedAt: "2026-12-22T12:00:00.000Z",
    },
  });

  const links: Record<string, unknown>[] = [
    {
      id: "lnk_doc_to_prj",
      srcType: "document",
      srcId: "doc_art",
      srcSpaceId: "spc_notes",
      dstType: "project",
      dstId: "prj_1",
      dstSpaceId: "spc_notes",
      relationKind: "relates_to",
      label: "Specs project",
    },
    {
      id: "lnk_task_to_node",
      srcType: "task",
      srcId: "tsk_1",
      srcSpaceId: "spc_notes",
      dstType: "outline_node",
      dstId: "nod_child",
      dstSpaceId: "spc_notes",
      relationKind: "relates_to",
    },
  ];
  if (options?.includeDanglingRelation) {
    links.push({
      id: "lnk_missing_dst",
      srcType: "task",
      srcId: "tsk_1",
      srcSpaceId: "spc_notes",
      dstType: "document",
      dstId: "doc_does_not_exist",
      dstSpaceId: "spc_notes",
      relationKind: "relates_to",
    });
  }

  const files: Record<string, Uint8Array> = {
    "_inkade/spaces.json": encoder.encode(
      JSON.stringify([
        { id: "spc_notes", slugPath: "notes", name: "Notes", slug: "notes" },
      ]),
    ),
    "notes/architecture-guide.md": encoder.encode(articleMd),
    "notes/roadmap.md": encoder.encode(outlineMd),
    "_inkade/outline-nodes.json": encoder.encode(
      JSON.stringify({
        version: 1,
        documents: {
          "notes/roadmap.md": ["nod_root", "nod_child"],
        },
      }),
    ),
    "_inkade/document-schemas.json": encoder.encode(JSON.stringify({ version: 1, schemas: [] })),
    "_inkade/document-assets.json": encoder.encode(JSON.stringify({ version: 1, assets: [] })),
    [`${INKADE_STANDALONE_BLOB_PATH_PREFIX}${attachmentSha}`]: attachmentBytes,
    [INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH]: encoder.encode(
      JSON.stringify({
        version: 1,
        completeness: "complete",
        attachments: [
          {
            attachmentId: "att_1",
            entryPath: `${INKADE_STANDALONE_BLOB_PATH_PREFIX}${attachmentSha}`,
            filename: "note.txt",
            mimeType: "text/plain",
            byteSize: attachmentBytes.byteLength,
            sha256: attachmentSha,
            bindings: [
              {
                documentPath: "notes/architecture-guide.md",
                documentId: "doc_art",
                source: "entity_attachment",
              },
            ],
          },
        ],
        missingAttachments: [],
      }),
    ),
    [INKADE_WORKSPACE_OBJECTS_MANIFEST_PATH]: encoder.encode(
      JSON.stringify({
        version: 1,
        completeness: "complete",
        objectTypes: [],
        objects: [],
        objectLinks: [],
        missingFiles: [],
      }),
    ),
    "_inkade/tasks.json": encoder.encode(
      JSON.stringify({
        version: 1,
        projects: [
          {
            id: "prj_1",
            spaceId: "spc_notes",
            title: "Stage 4",
            statusId: "active",
            summary: "Mobile local project summary",
            sortOrder: 0,
          },
        ],
        tasks: [
          {
            id: "tsk_1",
            spaceId: "spc_notes",
            projectId: "prj_1",
            title: "Export ZIP #keep-literal",
            descriptionMarkdown: "Task body from mobile local vault",
            statusId: "todo",
            priority: "p1",
            orderKey: "a0",
            scheduledDate: "2026-12-24",
            dueDate: "2026-12-31",
            tags: ["backup"],
          },
          {
            id: "tsk_2",
            spaceId: "spc_notes",
            projectId: "prj_1",
            parentTaskId: "tsk_1",
            title: "Verify restored subtask",
            descriptionMarkdown: "Child task body",
            statusId: "done",
            completedAt: "2026-12-22T18:00:00.000Z",
            priority: "p2",
            tags: [],
          },
        ],
      }),
    ),
    "_inkade/relations.json": encoder.encode(
      JSON.stringify({
        version: 1,
        links,
      }),
    ),
    [INKADE_WORKSPACE_BACKUP_MANIFEST_PATH]: encoder.encode(JSON.stringify(manifest)),
  };

  return {
    zipBytes: zipSync(files),
    attachmentBytes,
  };
}

describe("S4.3a ImportService mobile local-vault full restore (K08/K09)", () => {
  test("restores spaces, docs, outline nodes, projects, tasks, relations, and attachments into isolated empty SQLite via CommandPipeline", async () => {
    const { zipBytes, attachmentBytes } = buildMobileShapedBackupZip({
      includeDanglingRelation: true,
    });
    const target = await createTestApp({
      prefix: "inkade-s43a-restore-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();

    const pipelineKinds: string[] = [];
    const origRun = target.instance.services.commandPipeline.run.bind(
      target.instance.services.commandPipeline,
    );
    target.instance.services.commandPipeline.run = (command, principal, input, execCtx, options) => {
      pipelineKinds.push(command.kind);
      return origRun(command, principal, input, execCtx, options);
    };

    const result = await target.instance.services.importHub.commitImport(owner, {
      format: "obsidian",
      filename: "mobile-local-vault.zip",
      payloadBase64: Buffer.from(zipBytes).toString("base64"),
      conflictPolicy: "rename",
    });

    const relationErrors = (result.manifestDiagnostics ?? []).filter(
      (d) => d.manifestPath === "_inkade/relations.json" && d.severity === "error",
    );
    expect(relationErrors.length).toBeGreaterThanOrEqual(1);
    expect(relationErrors.every((d) => !d.message.includes("doc_does_not_exist"))).toBe(true);
    expect(result.completeness).toBe("partial");
    expect(pipelineKinds).toContain("import.project.create");
    expect(pipelineKinds).toContain("import.task.create");
    expect(pipelineKinds).toContain("import.relation.create");

    // 1. Space restored
    const spaces = await target.instance.kernel.workspaceAuth.listSpaces(owner.workspaceId, {
      includeArchived: true,
    });
    const notesSpace = spaces.find((s) => s.slug === "notes");
    expect(notesSpace).toBeDefined();

    // 2. Article & Outline restored
    const summaries = await target.instance.kernel.proseTree.listDocumentSummaries(
      owner.workspaceId,
      { includeTrashed: false, includeSystem: false, limit: null },
    );
    const articleSummary = summaries.find((d) => d.title === "Architecture Guide");
    const outlineSummary = summaries.find((d) => d.title === "Roadmap");
    expect(articleSummary).toBeDefined();
    expect(outlineSummary).toBeDefined();

    const article = await target.instance.kernel.proseTree.getDocumentById(
      owner.workspaceId,
      articleSummary!.id,
    );
    expect(article?.contentMarkdown).toContain("Offline content preserved end-to-end.");

    // 3. Attachment binary + binding restored
    const docBindings = await target.instance.kernel.blob.listBindingsForEntity(
      owner.workspaceId,
      { entityType: "document", entityId: articleSummary!.id },
    );
    expect(docBindings).toHaveLength(1);
    const downloaded = await target.instance.services.attachment.downloadAttachment(
      owner,
      docBindings[0]!.attachmentId,
    );
    expect(sha256(downloaded.bytes)).toBe(sha256(attachmentBytes));

    // 4. Outline nodes restored with parent-child structure
    const outlineNodes = (
      await target.instance.kernel.proseTree.listOutlineNodes(outlineSummary!.id)
    ).filter((n) => n.deletedAt === null);
    expect(outlineNodes).toHaveLength(2);
    const rootNode = outlineNodes.find((n) => n.parentNodeId === null);
    const childNode = outlineNodes.find((n) => n.parentNodeId === rootNode?.id);
    expect(rootNode?.contentMarkdown).toBe("Root item");
    expect(childNode?.contentMarkdown).toBe("Child item");

    // 5. Project restored with title -> name, statusId -> status, summary preserved
    const projects = await target.instance.kernel.work.listProjects(owner.workspaceId);
    const stage4Project = projects.find((p) => p.name === "Stage 4");
    expect(stage4Project).toBeDefined();
    expect(stage4Project?.spaceId).toBe(notesSpace!.id);
    expect(stage4Project?.status).toBe("in_progress");
    expect(stage4Project?.summary).toBe("Mobile local project summary");

    // 6. Tasks restored with remapped spaceId/projectId/parentTaskId & literal title preserved
    const taskPage = await target.instance.kernel.work.listTasks(owner.workspaceId, {
      includeCompleted: true,
      includeTrashed: true,
      limit: 50,
    });
    const tasks = taskPage.tasks;
    const parentTask = tasks.find((t) => t.title === "Export ZIP #keep-literal");
    const childTask = tasks.find((t) => t.title === "Verify restored subtask");
    expect(parentTask).toBeDefined();
    expect(parentTask?.spaceId).toBe(notesSpace!.id);
    expect(parentTask?.projectId).toBe(stage4Project!.id);
    expect(parentTask?.priority).toBe("p1");
    expect(parentTask?.scheduledDate).toBe("2026-12-24");
    expect(parentTask?.dueDate).toBe("2026-12-31");
    expect(parentTask?.descriptionMarkdown).toBe("Task body from mobile local vault");
    expect(parentTask?.tags).toContain("backup");

    expect(childTask).toBeDefined();
    expect(childTask?.parentTaskId).toBe(parentTask!.id);
    expect(childTask?.projectId).toBe(stage4Project!.id);
    expect(childTask?.completedAt).not.toBeNull();

    // 7. Relations restored across remapped document/project/task/outline_node endpoints
    const docLinks = await target.instance.kernel.object.listLinks(owner.workspaceId, {
      srcType: "document",
      srcId: articleSummary!.id,
    });
    expect(
      docLinks.some(
        (l) =>
          l.dstType === "project" &&
          l.dstId === stage4Project!.id &&
          l.relationKind === "relates_to" &&
          l.anchor?.anchorText === "Specs project",
      ),
    ).toBe(true);

    const taskLinks = await target.instance.kernel.object.listLinks(owner.workspaceId, {
      srcType: "task",
      srcId: parentTask!.id,
    });
    expect(
      taskLinks.some(
        (l) =>
          l.dstType === "outline_node" &&
          l.dstId === childNode!.id &&
          l.relationKind === "relates_to",
      ),
    ).toBe(true);

    // 8. Missing endpoint link safely skipped with non-leaking warning (no crash, no doc ID leak)
    const missingWarnings = result.warnings.filter((w) => /missing/i.test(w) && /relation/i.test(w));
    expect(missingWarnings).toHaveLength(1);
    expect(missingWarnings[0]).not.toContain("doc_does_not_exist");
  });

  test("restores cross-entity relations for plain unattached docs via documentPathBySourceId and emits non-leaking warnings on unknown spaceId", async () => {
    const currentJournalIdx =
      INLINE_MIGRATION_JOURNAL.entries[INLINE_MIGRATION_JOURNAL.entries.length - 1]?.idx ?? 3;
    const manifest = workspaceBackupManifestSchema.strict().parse({
      manifestVersion: 1,
      syncProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
      dbSchemaJournalIdx: currentJournalIdx,
      exportedAt: "2026-12-23T01:00:00.000Z",
      completeness: "complete",
    });

    const plainMd = serializeMarkdownWithFrontmatter({
      bodyMarkdown: "No attachments at all.",
      frontmatter: {
        title: "Plain Doc",
        kind: "article",
        tags: [],
        aliases: [],
      },
    });
    const unknownSpaceId = "spc_missing_secret_999";
    const files: Record<string, Uint8Array> = {
      "_inkade/spaces.json": encoder.encode(
        JSON.stringify([{ id: "spc_notes", slugPath: "notes", name: "Notes", slug: "notes" }]),
      ),
      "notes/plain-doc.md": encoder.encode(plainMd),
      "_inkade/tasks.json": encoder.encode(
        JSON.stringify({
          version: 1,
          projects: [
            {
              id: "prj_unknown_spc",
              spaceId: unknownSpaceId,
              title: "Fallback Project",
              statusId: "planned",
              summary: "",
              sortOrder: 0,
            },
          ],
          tasks: [
            {
              id: "tsk_unknown_spc",
              spaceId: unknownSpaceId,
              projectId: "prj_unknown_spc",
              title: "Fallback Task",
              descriptionMarkdown: "",
              statusId: "todo",
              tags: [],
            },
          ],
        }),
      ),
      "_inkade/relations.json": encoder.encode(
        JSON.stringify({
          version: 1,
          documentPathBySourceId: {
            doc_plain_no_att: "notes/plain-doc.md",
          },
          links: [
            {
              id: "lnk_plain_to_prj",
              srcType: "document",
              srcId: "doc_plain_no_att",
              dstType: "project",
              dstId: "prj_unknown_spc",
              relationKind: "relates_to",
            },
            {
              id: "lnk_plain_to_tsk",
              srcType: "document",
              srcId: "doc_plain_no_att",
              dstType: "task",
              dstId: "tsk_unknown_spc",
              relationKind: "relates_to",
            },
          ],
        }),
      ),
      [INKADE_WORKSPACE_BACKUP_MANIFEST_PATH]: encoder.encode(JSON.stringify(manifest)),
    };

    const target = await createTestApp({
      prefix: "inkade-s43fix-unattached-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const result = await target.instance.services.importHub.commitImport(owner, {
      format: "obsidian",
      filename: "plain-doc-relations.zip",
      payloadBase64: Buffer.from(zipSync(files)).toString("base64"),
      conflictPolicy: "rename",
    });

    const summaries = await target.instance.kernel.proseTree.listDocumentSummaries(
      owner.workspaceId,
      { includeTrashed: false, includeSystem: false, limit: null },
    );
    const plainDoc = summaries.find((d) => d.title === "Plain Doc");
    expect(plainDoc).toBeDefined();

    const projects = await target.instance.kernel.work.listProjects(owner.workspaceId);
    const fallbackProject = projects.find((p) => p.name === "Fallback Project");
    expect(fallbackProject).toBeDefined();

    const tasks = (
      await target.instance.kernel.work.listTasks(owner.workspaceId, {
        includeCompleted: true,
        includeTrashed: false,
        limit: 50,
      })
    ).tasks;
    const fallbackTask = tasks.find((t) => t.title === "Fallback Task");
    expect(fallbackTask).toBeDefined();

    const docLinks = await target.instance.kernel.object.listLinks(owner.workspaceId, {
      srcType: "document",
      srcId: plainDoc!.id,
    });
    expect(docLinks.some((l) => l.dstType === "project" && l.dstId === fallbackProject!.id)).toBe(true);
    expect(docLinks.some((l) => l.dstType === "task" && l.dstId === fallbackTask!.id)).toBe(true);

    const spaceWarnings = result.warnings.filter((w) => /unknown or archived space/i.test(w));
    expect(spaceWarnings.length).toBeGreaterThanOrEqual(2);
    for (const warning of spaceWarnings) {
      expect(warning).not.toContain(unknownSpaceId);
    }
  });

  test("EXT-43: restores mobile ZIP task attachment bindings completely and fails closed on missing or unauthorized task bindings", async () => {
    const taskAttachmentBytes = encoder.encode("ext43-task-attachment-roundtrip-bytes");
    const taskAttachmentSha = sha256(taskAttachmentBytes);
    const currentJournalIdx =
      INLINE_MIGRATION_JOURNAL.entries[INLINE_MIGRATION_JOURNAL.entries.length - 1]?.idx ?? 3;
    const manifest = workspaceBackupManifestSchema.strict().parse({
      manifestVersion: 1,
      syncProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
      dbSchemaJournalIdx: currentJournalIdx,
      exportedAt: "2026-12-23T01:00:00.000Z",
      completeness: "complete",
    });

    const buildTaskAttZip = (targetTaskId: string): Uint8Array =>
      zipSync({
        "_inkade/spaces.json": encoder.encode(
          JSON.stringify([{ id: "spc_ext43", slugPath: "tasks", name: "Tasks", slug: "tasks" }]),
        ),
        "_inkade/tasks.json": encoder.encode(
          JSON.stringify({
            version: 1,
            projects: [],
            tasks: [
              {
                id: "tsk_ext43_real",
                spaceId: "spc_ext43",
                title: "Task With Bound Zip Blob",
                descriptionMarkdown: "Carry attachment",
                statusId: "todo",
                tags: ["ops"],
              },
            ],
          }),
        ),
        [`${INKADE_STANDALONE_BLOB_PATH_PREFIX}${taskAttachmentSha}`]: taskAttachmentBytes,
        [INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH]: encoder.encode(
          JSON.stringify({
            version: 1,
            completeness: "complete",
            attachments: [
              {
                attachmentId: "att_ext43_task",
                entryPath: `${INKADE_STANDALONE_BLOB_PATH_PREFIX}${taskAttachmentSha}`,
                filename: "task-spec.txt",
                mimeType: "text/plain",
                byteSize: taskAttachmentBytes.byteLength,
                sha256: taskAttachmentSha,
                bindings: [
                  {
                    entityType: "task",
                    entityId: targetTaskId,
                    source: "entity_attachment",
                  },
                ],
              },
            ],
            missingAttachments: [],
          }),
        ),
        [INKADE_WORKSPACE_OBJECTS_MANIFEST_PATH]: encoder.encode(
          JSON.stringify({
            version: 1,
            completeness: "complete",
            objectTypes: [],
            objects: [],
            objectLinks: [],
            missingFiles: [],
          }),
        ),
        [INKADE_WORKSPACE_BACKUP_MANIFEST_PATH]: encoder.encode(JSON.stringify(manifest)),
      });

    // 1. Happy path: complete restore, zero diagnostics, attachment bound & downloadable with matching bytes
    const happyApp = await createTestApp({ prefix: "inkade-ext43-ok-", inMemory: true });
    const owner = makeOwnerPrincipal();
    const okZip = buildTaskAttZip("tsk_ext43_real");
    const okResult = await happyApp.instance.services.importHub.commitImport(owner, {
      format: "obsidian",
      filename: "ext43-ok.zip",
      payloadBase64: Buffer.from(okZip).toString("base64"),
      conflictPolicy: "rename",
    });
    expect(okResult.manifestDiagnostics ?? []).toEqual([]);
    expect(okResult.completeness).toBe("complete");

    const okTasks = (
      await happyApp.instance.kernel.work.listTasks(owner.workspaceId, {
        includeCompleted: true,
        includeTrashed: true,
        limit: 20,
      })
    ).tasks;
    const restoredTask = okTasks.find((t) => t.title === "Task With Bound Zip Blob");
    expect(restoredTask).toBeDefined();
    const taskBindings = await happyApp.instance.kernel.blob.listBindingsForEntity(
      owner.workspaceId,
      { entityType: "task", entityId: restoredTask!.id },
    );
    expect(taskBindings).toHaveLength(1);
    const downloaded = await happyApp.instance.services.attachment.downloadAttachment(
      owner,
      taskBindings[0]!.attachmentId,
    );
    expect(sha256(downloaded.bytes)).toBe(taskAttachmentSha);

    // 2. Negative path: missing task mapping triggers error diagnostic and completeness === "partial"
    const missingApp = await createTestApp({ prefix: "inkade-ext43-miss-", inMemory: true });
    const missingZip = buildTaskAttZip("tsk_ext43_missing");
    const missingResult = await missingApp.instance.services.importHub.commitImport(owner, {
      format: "obsidian",
      filename: "ext43-missing.zip",
      payloadBase64: Buffer.from(missingZip).toString("base64"),
      conflictPolicy: "rename",
    });
    expect(missingResult.completeness).toBe("partial");
    const missingDiag = (missingResult.manifestDiagnostics ?? []).find(
      (d) =>
        d.manifestPath === INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH &&
        d.severity === "error",
    );
    expect(missingDiag).toBeDefined();

    // 3. Scope-denied path: restricted principal lacking task write scope fails closed with denied_link diagnostic
    const allSpaces = await happyApp.instance.kernel.workspaceAuth.listSpaces(owner.workspaceId, {
      includeArchived: true,
    });
    const rootSpace = allSpaces.find((s) => s.id === restoredTask!.spaceId)!;
    const uploadedSecond = await happyApp.instance.services.attachment.uploadAttachment(owner, {
      filename: "denied.txt",
      mimeType: "text/plain",
      bytes: encoder.encode("denied-task-binding"),
    });
    const restrictedPrincipal: Principal = {
      kind: "token",
      tokenId: asApiTokenId("tok_ext43_ro"),
      tokenName: "read-only-token",
      workspaceId: owner.workspaceId,
      actorType: "agent",
      actorId: asApiTokenId("tok_ext43_ro"),
      scope: {
        permission: "read",
        spaceIds: [restoredTask!.spaceId],
        includeDescendants: true,
        denyHardDelete: true,
      },
    };
    const bundle = parseObsidianBundle(
      [
        {
          path: INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH,
          bytes: encoder.encode(
            JSON.stringify({
              version: 1,
              completeness: "complete",
              attachments: [
                {
                  attachmentId: "att_ext43_denied",
                  entryPath: `${INKADE_STANDALONE_BLOB_PATH_PREFIX}${taskAttachmentSha}`,
                  filename: "denied.txt",
                  mimeType: "text/plain",
                  byteSize: taskAttachmentBytes.byteLength,
                  sha256: taskAttachmentSha,
                  bindings: [
                    {
                      entityType: "task",
                      entityId: "tsk_ext43_real",
                      source: "entity_attachment",
                    },
                  ],
                },
              ],
              missingAttachments: [],
            }),
          ),
        },
      ],
      [],
    );
    const postCommit = createPostCommitQueue();
    const commitCtx = createImportCommitContext({
      deps: {
        kernel: happyApp.instance.kernel,
        documentService: happyApp.instance.services.document,
        attachmentService: happyApp.instance.services.attachment,
        auditService: happyApp.instance.services.audit,
        sseHub: new SseHub({ spaces: happyApp.instance.kernel }),
      },
      principal: restrictedPrincipal,
      input: {
        format: "obsidian",
        filename: "denied.zip",
        payloadBase64: "",
      },
      batchId: okResult.batchId,
      transport: "system",
      policy: "rename",
      titleOverride: undefined,
      bundle,
      execCtx: createExecutionContext({
        transport: "system",
        batchId: okResult.batchId,
        executionMode: "autonomous",
        commandTransport: "import",
        postCommit,
      }),
      postCommit,
      commandPipeline: happyApp.instance.services.commandPipeline,
      rootSpace,
      allSpaces,
      existingDocs: [],
    });
    commitCtx.attachmentIdBySourceId.set("att_ext43_denied", uploadedSecond.attachment.id);
    commitCtx.authorizedAttachmentIds.add(uploadedSecond.attachment.id);
    commitCtx.importedTaskIdBySourceId.set("tsk_ext43_real", restoredTask!.id);

    const boundCount = await restoreImportedTaskAttachmentBindings(commitCtx);
    expect(boundCount).toBe(0);
    expect(
      commitCtx.manifestDiagnostics.some(
        (d) =>
          d.manifestPath === INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH &&
          d.severity === "error" &&
          d.code === "denied_link",
      ),
    ).toBe(true);
    const bindingsAfterDenied = await happyApp.instance.kernel.blob.listBindingsForEntity(
      owner.workspaceId,
      { entityType: "task", entityId: restoredTask!.id },
    );
    expect(bindingsAfterDenied.some((b) => b.attachmentId === uploadedSecond.attachment.id)).toBe(false);
  });
});
