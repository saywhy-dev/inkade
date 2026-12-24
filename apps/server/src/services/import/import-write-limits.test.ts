import { describe, expect, test } from "bun:test";
import { zipSync } from "fflate";
import {
  asAuditBatchId,
  asDocumentId,
  asSpaceId,
  AUDIT_TRANSPORTS,
  DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH,
  INKADE_WORKSPACE_BACKUP_MANIFEST_PATH,
  type ImportConflictPolicy,
  type ImportManifestDiagnostic,
  type Space,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS, INLINE_MIGRATION_JOURNAL } from "@inkade/db";
import { createCommandPipeline } from "../../application/command-pipeline.ts";
import { createExecutionContext } from "../../application/execution-context.ts";
import { createPostCommitQueue } from "../../application/post-commit.ts";
import {
  createTestApp,
  expectInkadeError,
  makeOwnerPrincipal,
  makeScopedPrincipal,
  registerAutoCleanup,
} from "../../test/harness.ts";
import type { Principal } from "../../types.ts";
import { createImportCommitContext } from "./commit/context.ts";
import { assertImportCommitScope } from "./commit/scope-preflight.ts";
import type { ImportServiceDeps, ParsedImportBundle, ParsedImportDocCandidate } from "./types.ts";

registerAutoCleanup();

const DOC_TITLE_MAX = 300;

function uniqueTags(count: number, prefix = "tag"): string[] {
  return Array.from({ length: count }, (_, i) => `${prefix}${i}`);
}

function zipMarkdown(files: Record<string, string>): string {
  const enc = new TextEncoder();
  return Buffer.from(
    zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, enc.encode(v)]))),
  ).toString("base64");
}

describe("R6 import merged final-state write limits", () => {
  test("import rejects over-limit title, rename suffix overflow, merged tags on create/overwrite, frontmatter-expanded body, and ZIP bomb with zero partial writes", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-r6-import-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const spaceId = DEFAULT_SPACE_IDS.research;

    const docsCount = async () =>
      (
        await instance.kernel.proseTree.listDocumentSummaries(owner.workspaceId, {
          includeTrashed: true,
          limit: null,
        })
      ).length;
    const before = await docsCount();

    await expectInkadeError(
      instance.services.importHub.commitImport(owner, {
        format: "obsidian",
        filename: "title-over.zip",
        targetSpaceId: spaceId,
        payloadBase64: zipMarkdown({
          "a-good.md": "---\ntitle: Should Not Persist\nkind: article\n---\n\nbody\n",
          "zz-title.md": `---\ntitle: ${"T".repeat(DOC_TITLE_MAX + 1)}\nkind: article\n---\n\nbody\n`,
        }),
      }),
      { status: 400, code: "VALIDATION_ERROR" },
    );
    expect(await docsCount()).toBe(before);

    const maxTitle = "R".repeat(DOC_TITLE_MAX);
    const existingMax = await instance.services.document.createDocument(owner, {
      spaceId,
      kind: "article",
      title: maxTitle,
      contentMarkdown: "existing",
    });
    const afterSeed = await docsCount();
    await expectInkadeError(
      instance.services.importHub.commitImport(owner, {
        format: "obsidian",
        filename: "rename-over.zip",
        targetSpaceId: spaceId,
        conflictPolicy: "rename",
        payloadBase64: zipMarkdown({
          "dup.md": `---\ntitle: ${maxTitle}\nkind: article\n---\n\ndup body\n`,
        }),
      }),
      { status: 400, code: "VALIDATION_ERROR" },
    );
    expect(await docsCount()).toBe(afterSeed);

    const taggedDoc = await instance.services.document.createDocument(owner, {
      spaceId,
      kind: "article",
      title: "Overwrite Tags Limit",
      contentMarkdown: "original",
      tags: uniqueTags(150, "ow"),
    });
    const afterTagged = await docsCount();
    await expectInkadeError(
      instance.services.importHub.commitImport(owner, {
        format: "obsidian",
        filename: "overwrite-tags.zip",
        targetSpaceId: spaceId,
        conflictPolicy: "overwrite",
        payloadBase64: zipMarkdown({
          "overwrite.md": `---\ntitle: Overwrite Tags Limit\nkind: article\ntags: [${uniqueTags(51, "in").join(", ")}]\n---\n\nnew body\n`,
        }),
      }),
      { status: 400, code: "VALIDATION_ERROR" },
    );
    const stillOriginal = await instance.kernel.proseTree.getDocumentById(owner.workspaceId, taggedDoc.id);
    expect(stillOriginal?.version).toBe(taggedDoc.version);
    expect(stillOriginal?.tags).toHaveLength(150);
    expect(await docsCount()).toBe(afterTagged);

    const bodyNearLimit = "m".repeat(DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH - 5);
    await expectInkadeError(
      instance.services.importHub.commitImport(owner, {
        format: "obsidian",
        filename: "fm-body-over.zip",
        targetSpaceId: spaceId,
        payloadBase64: zipMarkdown({
          "fm.md": `---\ntitle: FM Overflow\nkind: article\ncustomField: ${"f".repeat(100)}\n---\n\n${bodyNearLimit}`,
        }),
      }),
      { status: 400, code: "VALIDATION_ERROR" },
    );
    expect(await docsCount()).toBe(afterTagged);
    expect(existingMax.id).toBeTruthy();

    const bombEntries: Record<string, Uint8Array> = {};
    const zeroBlock = new Uint8Array(64 * 1024);
    for (let i = 0; i < 120; i += 1) {
      bombEntries[`pad-${i}.md`] = zeroBlock;
    }
    const aggregateBomb = zipSync(bombEntries, { level: 1 });
    await expectInkadeError(
      instance.services.importHub.previewImport(owner, {
        format: "obsidian",
        filename: "agg-bomb.zip",
        targetSpaceId: spaceId,
        payloadBase64: Buffer.from(aggregateBomb).toString("base64"),
      }),
      { status: 400, code: "VALIDATION_ERROR" },
    );
    await expectInkadeError(
      instance.services.importHub.commitImport(owner, {
        format: "obsidian",
        filename: "agg-bomb.zip",
        targetSpaceId: spaceId,
        payloadBase64: Buffer.from(aggregateBomb).toString("base64"),
      }),
      { status: 400, code: "VALIDATION_ERROR" },
    );
    expect(await docsCount()).toBe(afterTagged);
  });
});

function makeDocCandidate(
  overrides: Partial<ParsedImportDocCandidate> = {},
): ParsedImportDocCandidate {
  return {
    sourcePath: "note.md",
    folderSegments: [],
    title: "Preflight Note",
    kind: "article",
    markdownBody: "hello",
    tags: [],
    aliases: [],
    properties: {},
    contentFingerprint: "fp_preflight",
    rawWikilinksCount: 0,
    localAttachmentRefs: [],
    ...overrides,
  };
}

function makeBundle(overrides: Partial<ParsedImportBundle> = {}): ParsedImportBundle {
  return {
    docs: [],
    attachments: [],
    schemas: [],
    warnings: [],
    attachmentManifest: null,
    attachmentRestore: null,
    ...overrides,
  };
}

describe("assertImportCommitScope pre-flight invariants", () => {
  test("validates backup manifest diagnostics, space manifest collisions, schema folder projection, titleOverride, outline inline tags, conflict policies, and existing folder matching", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-scope-preflight-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const deps: ImportServiceDeps = {
      kernel: instance.kernel,
      documentService: instance.services.document,
      attachmentService: instance.services.attachment,
      auditService: instance.services.audit,
      sseHub: instance.sseHub,
    };
    const rootSpace = (await instance.kernel.workspaceAuth.getSpaceById(
      owner.workspaceId,
      DEFAULT_SPACE_IDS.research,
    ))!;
    const archivedChild = await instance.kernel.workspaceAuth.createSpace(owner.workspaceId, {
      parentId: rootSpace.id,
      name: "Imported",
      slug: "imported-archived",
    });
    await instance.kernel.workspaceAuth.archiveSpace(owner.workspaceId, archivedChild.id);
    const activeChild = await instance.kernel.workspaceAuth.createSpace(owner.workspaceId, {
      parentId: rootSpace.id,
      name: "NotesFolder",
      slug: "notes-folder",
    });
    const otherParent = await instance.kernel.workspaceAuth.createSpace(owner.workspaceId, {
      parentId: null,
      name: "OtherRoot",
      slug: "other-root",
    });
    await instance.kernel.workspaceAuth.createSpace(owner.workspaceId, {
      parentId: otherParent.id,
      name: "OnlyElsewhere",
      slug: "only-elsewhere",
    });

    const existingDoc = await instance.services.document.createDocument(owner, {
      spaceId: rootSpace.id,
      kind: "article",
      title: "Existing Target",
      contentMarkdown: "existing body",
    });
    const existingOutline = await instance.services.document.createDocument(owner, {
      spaceId: rootSpace.id,
      kind: "outline",
      title: "Existing Outline",
      contentMarkdown: "",
    });
    const existingDocs = await instance.kernel.proseTree.listDocumentSummaries(owner.workspaceId, {
      includeTrashed: false,
      limit: null,
    });
    const allSpaces = await instance.kernel.workspaceAuth.listSpaces(owner.workspaceId, {
      includeArchived: true,
    });

    const makeCtx = (options: {
      readonly principal?: Principal;
      readonly bundle: ParsedImportBundle;
      readonly policy?: ImportConflictPolicy;
      readonly titleOverride?: string;
      readonly depsOverride?: ImportServiceDeps;
      readonly spacesOverride?: readonly Space[];
      readonly existingDocsOverride?: typeof existingDocs;
    }) => {
      const principal = options.principal ?? owner;
      const postCommit = createPostCommitQueue();
      const execCtx = createExecutionContext({
        transport: AUDIT_TRANSPORTS.byKey.Rest,
        postCommit,
      });
      const pipeline = createCommandPipeline({ kernel: instance.kernel, sseHub: instance.sseHub });
      return createImportCommitContext({
        deps: options.depsOverride ?? deps,
        principal,
        input: {
          format: "obsidian",
          filename: "preflight.zip",
          targetSpaceId: rootSpace.id,
          payloadBase64: "",
        },
        batchId: asAuditBatchId("bat_preflight_1"),
        transport: AUDIT_TRANSPORTS.byKey.Rest,
        policy: options.policy ?? "rename",
        titleOverride: options.titleOverride,
        bundle: options.bundle,
        execCtx,
        postCommit,
        commandPipeline: pipeline,
        rootSpace,
        allSpaces: options.spacesOverride ?? allSpaces,
        existingDocs: options.existingDocsOverride ?? existingDocs,
      });
    };

    // 1. Non-fatal diagnostics pass; malformed_manifest and unsupported_version errors fail closed.
    const nonFatalDiags: ImportManifestDiagnostic[] = [
      {
        manifestPath: "_inkade/warnings.json",
        severity: "error",
        code: "malformed_manifest",
        message: "ignored path",
      },
      {
        manifestPath: INKADE_WORKSPACE_BACKUP_MANIFEST_PATH,
        severity: "warning",
        code: "malformed_manifest",
        message: "warning only",
      },
      {
        manifestPath: INKADE_WORKSPACE_BACKUP_MANIFEST_PATH,
        severity: "error",
        code: "missing_parent_space",
        message: "other code",
      },
    ];
    await assertImportCommitScope(
      makeCtx({ bundle: makeBundle({ manifestDiagnostics: nonFatalDiags }) }),
      null,
    );
    await expectInkadeError(
      assertImportCommitScope(
        makeCtx({
          bundle: makeBundle({
            manifestDiagnostics: [
              {
                manifestPath: INKADE_WORKSPACE_BACKUP_MANIFEST_PATH,
                severity: "error",
                code: "malformed_manifest",
                message: "bad manifest json",
              },
            ],
          }),
        }),
        null,
      ),
      { code: "VALIDATION_ERROR" },
    );
    await expectInkadeError(
      assertImportCommitScope(
        makeCtx({
          bundle: makeBundle({
            manifestDiagnostics: [
              {
                manifestPath: INKADE_WORKSPACE_BACKUP_MANIFEST_PATH,
                severity: "error",
                code: "unsupported_version",
                message: "version 99 unsupported",
              },
            ],
          }),
        }),
        null,
      ),
      { code: "VALIDATION_ERROR" },
    );

    // 2. collectTakenManifestSpaceIds filters invalid IDs, skips local spaces, and remaps global collisions.
    const queriedIds: string[] = [];
    const origSpaceIdExists = instance.kernel.workspaceAuth.spaceIdExists.bind(
      instance.kernel.workspaceAuth,
    );
    const trackingDeps: ImportServiceDeps = {
      ...deps,
      kernel: {
        ...instance.kernel,
        workspaceAuth: {
          ...instance.kernel.workspaceAuth,
          spaceIdExists: (id) => {
            queriedIds.push(id);
            return id === "spc_foreign_taken" ? Promise.resolve(true) : origSpaceIdExists(id);
          },
        },
      },
    };
    const noDescendantWriter = makeScopedPrincipal(
      {
        permission: "write",
        spaceIds: [rootSpace.id],
        includeDescendants: false,
      },
      { workspaceId: owner.workspaceId },
    );
    await expectInkadeError(
      assertImportCommitScope(
        makeCtx({
          depsOverride: trackingDeps,
          bundle: makeBundle({
            spaceManifest: [
              {
                id: asSpaceId(rootSpace.id),
                slugPath: rootSpace.slug,
                slug: rootSpace.slug,
                name: rootSpace.name,
              },
              {
                id: asSpaceId("bad_not_spc"),
                slugPath: "bad",
                slug: "bad",
                name: "Bad",
              },
              {
                id: asSpaceId("spc_foreign_taken"),
                slugPath: "foreign",
                slug: "foreign",
                name: "Foreign",
              },
            ],
            schemas: [
              {
                folderPath: "   ",
                fields: [{ key: "k", label: "K", type: "text", options: [], showInTable: true, showInCard: false, requiredByAgent: false }],
              },
            ],
          }),
          principal: noDescendantWriter,
        }),
        null,
      ),
      { code: "FORBIDDEN" },
    );
    expect(queriedIds).toEqual(["spc_foreign_taken"]);

    // 3. Schema loop ignores archived "Imported" folder (forces create -> FORBIDDEN when includeDescendants=false),
    //    and reuses active child space by case-insensitive name (Document scope denied rather than create-child).
    let reusedSchemaErr: unknown;
    try {
      await assertImportCommitScope(
        makeCtx({
          principal: noDescendantWriter,
          bundle: makeBundle({
            schemas: [
              {
                folderPath: "notesfolder",
                fields: [{ key: "f1", label: "F1", type: "text", options: [], showInTable: true, showInCard: false, requiredByAgent: false }],
              },
            ],
          }),
        }),
        null,
      );
    } catch (err) {
      reusedSchemaErr = err;
    }
    expect((reusedSchemaErr as { code?: string; message?: string })?.code).toBe("FORBIDDEN");
    expect((reusedSchemaErr as { message?: string })?.message).not.toContain("cannot create child spaces");
    const descendantWriter = makeScopedPrincipal(
      {
        permission: "write",
        spaceIds: [rootSpace.id],
        includeDescendants: true,
      },
      { workspaceId: owner.workspaceId },
    );
    await assertImportCommitScope(
      makeCtx({
        principal: descendantWriter,
        bundle: makeBundle({
          schemas: [
            {
              folderPath: "notesfolder",
              fields: [{ key: "f1", label: "F1", type: "text", options: [], showInTable: true, showInCard: false, requiredByAgent: false }],
            },
          ],
        }),
      }),
      null,
    );
    await expectInkadeError(
      assertImportCommitScope(
        makeCtx({
          principal: noDescendantWriter,
          bundle: makeBundle({
            schemas: [
              {
                folderPath: "   ",
                fields: [{ key: "f2", label: "F2", type: "text", options: [], showInTable: true, showInCard: false, requiredByAgent: false }],
              },
            ],
          }),
        }),
        null,
      ),
      { code: "FORBIDDEN", messageIncludes: "cannot create child spaces" },
    );

    // 4. resolveExistingFolderSpace handles blank segment ("Imported"), archived match, wrong parent, and active case-insensitive match.
    await assertImportCommitScope(
      makeCtx({
        principal: descendantWriter,
        bundle: makeBundle({
          docs: [makeDocCandidate({ folderSegments: ["notesfolder"] })],
        }),
      }),
      null,
    );
    let reusedDocErr: unknown;
    try {
      await assertImportCommitScope(
        makeCtx({
          principal: noDescendantWriter,
          bundle: makeBundle({
            docs: [makeDocCandidate({ folderSegments: ["notesfolder"] })],
          }),
        }),
        null,
      );
    } catch (err) {
      reusedDocErr = err;
    }
    expect((reusedDocErr as { code?: string; message?: string })?.code).toBe("FORBIDDEN");
    expect((reusedDocErr as { message?: string })?.message).not.toContain("cannot create child spaces");
    await expectInkadeError(
      assertImportCommitScope(
        makeCtx({
          principal: noDescendantWriter,
          bundle: makeBundle({
            docs: [makeDocCandidate({ folderSegments: ["   "] })],
          }),
        }),
        null,
      ),
      { code: "FORBIDDEN", messageIncludes: "cannot create child spaces" },
    );
    await expectInkadeError(
      assertImportCommitScope(
        makeCtx({
          principal: noDescendantWriter,
          bundle: makeBundle({
            docs: [makeDocCandidate({ folderSegments: ["onlyelsewhere"] })],
          }),
        }),
        null,
      ),
      { code: "FORBIDDEN", messageIncludes: "cannot create child spaces" },
    );
    expect(activeChild.id).toBeTruthy();

    // 5. titleOverride applies only when bundle.docs.length === 1.
    await expectInkadeError(
      assertImportCommitScope(
        makeCtx({
          titleOverride: "O".repeat(DOC_TITLE_MAX + 1),
          bundle: makeBundle({ docs: [makeDocCandidate()] }),
        }),
        null,
      ),
      { code: "VALIDATION_ERROR" },
    );
    await assertImportCommitScope(
      makeCtx({
        titleOverride: "O".repeat(DOC_TITLE_MAX + 1),
        bundle: makeBundle({
          docs: [
            makeDocCandidate({ title: "Doc One" }),
            makeDocCandidate({ sourcePath: "two.md", title: "Doc Two" }),
          ],
        }),
      }),
      null,
    );

    // 6. Outline inline #tag guard runs for agent tokens during preflight (both create and overwrite).
    const tagRestrictedAgent = makeScopedPrincipal(
      {
        permission: "write",
        spaceIds: [rootSpace.id],
        tagAllowlist: ["allowed"],
      },
      { workspaceId: owner.workspaceId },
    );
    await expectInkadeError(
      assertImportCommitScope(
        makeCtx({
          principal: tagRestrictedAgent,
          policy: "rename",
          bundle: makeBundle({
            docs: [
              makeDocCandidate({
                kind: "outline",
                title: "Outline With Blocked Tag",
                tags: ["allowed"],
                markdownBody: "- bullet with #blocked\n",
              }),
            ],
          }),
        }),
        null,
      ),
      { code: "FORBIDDEN" },
    );
    await expectInkadeError(
      assertImportCommitScope(
        makeCtx({
          principal: tagRestrictedAgent,
          policy: "overwrite",
          bundle: makeBundle({
            docs: [
              makeDocCandidate({
                kind: "outline",
                title: existingOutline.title,
                tags: ["allowed"],
                markdownBody: "- overwritten with #blocked\n",
              }),
            ],
          }),
        }),
        null,
      ),
      { code: "FORBIDDEN" },
    );

    // 7. policy=overwrite: unmatched runs final limits; vanished doc returns cleanly without create check.
    await expectInkadeError(
      assertImportCommitScope(
        makeCtx({
          policy: "overwrite",
          bundle: makeBundle({
            docs: [makeDocCandidate({ title: "U".repeat(DOC_TITLE_MAX + 1) })],
          }),
        }),
        null,
      ),
      { code: "VALIDATION_ERROR" },
    );
    const vanishedDeps: ImportServiceDeps = {
      ...deps,
      kernel: {
        ...instance.kernel,
        proseTree: {
          ...instance.kernel.proseTree,
          getDocumentById: () => Promise.resolve(null),
        },
      },
    };
    await assertImportCommitScope(
      makeCtx({
        depsOverride: vanishedDeps,
        policy: "overwrite",
        bundle: makeBundle({
          docs: [
            makeDocCandidate({
              title: existingDoc.title,
              tags: uniqueTags(205, "van"),
            }),
          ],
        }),
      }),
      null,
    );

    // 8. policy=skip skips limits on matched doc, enforces limits on unmatched doc.
    await assertImportCommitScope(
      makeCtx({
        policy: "skip",
        bundle: makeBundle({
          docs: [
            makeDocCandidate({
              title: existingDoc.title,
              tags: uniqueTags(205, "skp"),
            }),
          ],
        }),
      }),
      null,
    );
    await expectInkadeError(
      assertImportCommitScope(
        makeCtx({
          policy: "skip",
          bundle: makeBundle({
            docs: [
              makeDocCandidate({
                title: "Unmatched Too Long".repeat(30),
              }),
            ],
          }),
        }),
        null,
      ),
      { code: "VALIDATION_ERROR" },
    );

    // 9. policy=rename catches duplicate title within the same batch (plannedTitles) even when unmatched on server.
    const exactMax = "B".repeat(DOC_TITLE_MAX);
    await expectInkadeError(
      assertImportCommitScope(
        makeCtx({
          policy: "rename",
          bundle: makeBundle({
            docs: [
              makeDocCandidate({ sourcePath: "b1.md", title: exactMax }),
              makeDocCandidate({ sourcePath: "b2.md", title: exactMax }),
            ],
          }),
        }),
        null,
      ),
      { code: "VALIDATION_ERROR" },
    );

    // 10. policy=skip never renames duplicate unmatched titles in the same batch.
    await assertImportCommitScope(
      makeCtx({
        policy: "skip",
        bundle: makeBundle({
          docs: [
            makeDocCandidate({ sourcePath: "s1.md", title: exactMax }),
            makeDocCandidate({ sourcePath: "s2.md", title: exactMax }),
          ],
        }),
      }),
      null,
    );

    // 11. Article kind does not run planImportedOutline (heading/list lines stay non-outline).
    const longSingleLine = `- ${"x".repeat(25_000)}\n`;
    await assertImportCommitScope(
      makeCtx({
        principal: tagRestrictedAgent,
        policy: "rename",
        bundle: makeBundle({
          docs: [
            makeDocCandidate({
              kind: "article",
              title: "Article Not Outline",
              tags: ["allowed"],
              markdownBody: `${longSingleLine}# #blocked\n`,
            }),
          ],
        }),
      }),
      null,
    );

    // 12. Overwrite matching an existing doc returns early from assertOverwriteTargetWritable (skips create title limit check).
    await assertImportCommitScope(
      makeCtx({
        policy: "overwrite",
        bundle: makeBundle({
          docs: [
            makeDocCandidate({
              title: `${existingDoc.title}`,
              tags: ["ow_ok"],
            }),
          ],
        }),
      }),
      null,
    );
    const matchedByUrl = await instance.services.document.createDocument(owner, {
      spaceId: rootSpace.id,
      kind: "article",
      title: "Short URL Target",
      sourceUrl: "https://example.com/import-overwrite-match",
      contentMarkdown: "url body",
    });
    const docsWithUrl = await instance.kernel.proseTree.listDocumentSummaries(owner.workspaceId, {
      includeTrashed: false,
      limit: null,
    });
    await assertImportCommitScope(
      makeCtx({
        policy: "overwrite",
        existingDocsOverride: docsWithUrl,
        bundle: makeBundle({
          docs: [
            makeDocCandidate({
              sourceUrl: matchedByUrl.sourceUrl ?? undefined,
              title: "Q".repeat(DOC_TITLE_MAX + 5),
              markdownBody: "updated via sourceUrl match",
            }),
          ],
        }),
      }),
      null,
    );
    expect(asDocumentId(existingDoc.id)).toBe(existingDoc.id);

    // 13. F-P1-15/P2-21: unrepairable schema error rejects preflight with zero writes; overlong fields never 500.
    const docsBeforeSchemaReject = (
      await instance.kernel.proseTree.listDocumentSummaries(owner.workspaceId, {
        includeTrashed: true,
        limit: null,
      })
    ).length;
    const invalidTaskCandidate = {
      sourceId: "tsk_schema_invalid",
      sourceSpaceId: rootSpace.id,
      sourceProjectId: null,
      sourceParentTaskId: null,
      title: "Schema invalid tags",
      descriptionMarkdown: "",
      statusId: null,
      tags: uniqueTags(101, "too-many"),
      completedAt: null,
      canceledAt: null,
      trashedAt: null,
    };
    await expectInkadeError(
      assertImportCommitScope(
        makeCtx({
          bundle: makeBundle({
            tasksBundle: { projects: [], tasks: [invalidTaskCandidate] },
          }),
        }),
        null,
      ),
      { code: "VALIDATION_ERROR" },
    );
    const docsAfterSchemaReject = (
      await instance.kernel.proseTree.listDocumentSummaries(owner.workspaceId, {
        includeTrashed: true,
        limit: null,
      })
    ).length;
    expect(docsAfterSchemaReject).toBe(docsBeforeSchemaReject);

    const currentJournalIdx =
      INLINE_MIGRATION_JOURNAL.entries[INLINE_MIGRATION_JOURNAL.entries.length - 1]?.idx ?? 3;
    const overlongZip = zipSync({
      "_inkade/tasks.json": new TextEncoder().encode(
        JSON.stringify({
          version: 1,
          projects: [],
          tasks: [
            {
              id: "tsk_overlong_http",
              spaceId: rootSpace.id,
              title: "T".repeat(1500),
              tags: ["x".repeat(121)],
            },
          ],
        }),
      ),
      "_inkade/backup-manifest.json": new TextEncoder().encode(
        JSON.stringify({
          manifestVersion: 1,
          syncProtocolVersion: 4,
          dbSchemaJournalIdx: currentJournalIdx,
          exportedAt: "2026-01-01T00:00:00.000Z",
          completeness: "complete",
        }),
      ),
    });
    const overlongHttp = await instance.app.request(
      "http://inkade.test/api/v1/import/commit",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          format: "obsidian",
          filename: "overlong-http.zip",
          payloadBase64: Buffer.from(overlongZip).toString("base64"),
          conflictPolicy: "rename",
        }),
      },
    );
    expect(overlongHttp.status).toBe(201);
    expect(overlongHttp.status).not.toBe(500);
  });
});
