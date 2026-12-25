import { describe, expect, test } from "bun:test";
import { zipSync } from "fflate";
import {
  asAuditBatchId,
  asDocumentId,
  asObjectId,
  asSpaceId,
  AUDIT_TRANSPORTS,
  createId,
  DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH,
  ID_PREFIXES,
  INKADE_WORKSPACE_BACKUP_MANIFEST_PATH,
  INKADE_WORKSPACE_OBJECTS_MANIFEST_PATH,
  type ImportConflictPolicy,
  type ImportManifestDiagnostic,
  type OpenEntityType,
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
    expect(overlongHttp.status).toBe(400);
    expect(overlongHttp.status).not.toBe(500);
    const tasksAfterOverlong = await instance.kernel.work.listTasks(owner.workspaceId, {
      includeCompleted: true,
      limit: 50,
    });
    expect(tasksAfterOverlong.tasks).toHaveLength(0);

    // Overlong space name/slug in _inkade/spaces.json must fail closed with 400 and zero writes.
    const spacesBeforeBadSpace = (
      await instance.kernel.workspaceAuth.listSpaces(owner.workspaceId)
    ).length;
    const badSpaceZip = zipSync({
      "_inkade/spaces.json": new TextEncoder().encode(
        JSON.stringify([
          { id: "spc_overlong_http", slugPath: "overlong-space", name: "N".repeat(500), slug: "s".repeat(300) },
        ]),
      ),
    });
    const badSpaceHttp = await instance.app.request(
      "http://inkade.test/api/v1/import/commit",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          format: "obsidian",
          filename: "bad-space.zip",
          payloadBase64: Buffer.from(badSpaceZip).toString("base64"),
          conflictPolicy: "rename",
        }),
      },
    );
    expect(badSpaceHttp.status).toBe(400);
    expect(
      (await instance.kernel.workspaceAuth.listSpaces(owner.workspaceId)).length,
    ).toBe(spacesBeforeBadSpace);
  });

  test("14. scope-preflight validates nested manifest spaces, standalone objects, agent required fields, and pending doc schemas", async () => {
    const { instance } = await createTestApp({ prefix: "inkade-preflight-matrix-", inMemory: true });
    const owner = makeOwnerPrincipal();
    const baseScoped = makeScopedPrincipal({
      permission: "write",
      spaceIds: "*",
      includeDescendants: true,
    });
    if (baseScoped.kind !== "token") {
      throw new Error("Expected token principal from makeScopedPrincipal");
    }
    const agentPrincipal: Principal = {
      ...baseScoped,
      actorType: "agent",
    };
    const enc = new TextEncoder();

    // A) Nested valid manifest space + existing space + orphan space (missing parent -> 201 partial)
    const nestedSpaceZip = zipSync({
      "_inkade/spaces.json": enc.encode(
        JSON.stringify([
          { id: DEFAULT_SPACE_IDS.research, slugPath: "research", name: "Research", slug: "research" },
          { id: "spc_child_ok", slugPath: "pf-parent/pf-child", name: "PF Child", slug: "pf-child" },
          { id: "spc_pf_parent", slugPath: "pf-parent", name: "PF Parent", slug: "pf-parent" },
          { id: "spc_pf_orphan", slugPath: "no-such-root/orphan", name: "Orphan", slug: "orphan" },
        ]),
      ),
    });
    const nestedRes = await instance.app.request("http://inkade.test/api/v1/import/commit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        format: "obsidian",
        filename: "nested-spaces.zip",
        payloadBase64: Buffer.from(nestedSpaceZip).toString("base64"),
        conflictPolicy: "rename",
      }),
    });
    expect(nestedRes.status).toBe(201);
    const spacesAfterNested = await instance.kernel.workspaceAuth.listSpaces(owner.workspaceId);
    expect(spacesAfterNested.some((s) => s.slug === "pf-parent")).toBe(true);
    expect(spacesAfterNested.some((s) => s.slug === "pf-child")).toBe(true);

    // B) Standalone object validation against workspace schema, manifest fields, title limits & requiredByAgent
    const strictType: OpenEntityType = "custom:pf_strict";
    await instance.kernel.object.createObjectType(owner.workspaceId, {
      typeId: strictType,
      name: "PF Strict",
      pluralName: "PF Stricts",
      allowAgentWrite: true,
    });
    await instance.kernel.object.upsertPropertySchema(owner.workspaceId, {
      id: createId(ID_PREFIXES.entityPropertySchema),
      entityType: strictType,
      scopeType: "workspace",
      fields: [
        {
          key: "score",
          label: "Score",
          type: "number",
          options: [],
          showInTable: true,
          showInCard: false,
          requiredByAgent: true,
        },
      ],
    });
    const parentSpace = spacesAfterNested.find((s) => s.slug === "pf-parent")!;
    const childSpace = spacesAfterNested.find((s) => s.slug === "pf-child")!;
    await instance.kernel.object.upsertPropertySchema(owner.workspaceId, {
      id: createId(ID_PREFIXES.entityPropertySchema),
      entityType: strictType,
      scopeType: "space",
      scopeId: childSpace.id,
      fields: [
        {
          key: "childCount",
          label: "Child Count",
          type: "number",
          options: [],
          showInTable: true,
          showInCard: false,
          requiredByAgent: false,
        },
      ],
    });
    const makeObjZip = (opts: {
      title?: string;
      data?: Record<string, unknown>;
      spaceId?: string;
      spacePath?: string;
      typeFields?: readonly Record<string, unknown>[];
      includeCompanion?: boolean;
    }) =>
      Buffer.from(
        zipSync({
          ...(opts.includeCompanion
            ? { "companion.md": enc.encode("---\ntitle: Companion\nkind: article\n---\n\nbody\n") }
            : {}),
          [INKADE_WORKSPACE_OBJECTS_MANIFEST_PATH]: enc.encode(
            JSON.stringify({
              version: 1,
              completeness: "complete",
              objectTypes: [
                {
                  typeId: strictType,
                  name: "PF Strict",
                  pluralName: "PF Stricts",
                  icon: null,
                  description: "",
                  capabilities: [],
                  defaultLayout: "table",
                  allowAgentWrite: true,
                  fields: opts.typeFields ?? [],
                },
              ],
              objects: [
                {
                  objectId: "obj_pf_test",
                  typeId: strictType,
                  spacePath: opts.spacePath ?? "pf-parent/pf-child",
                  spaceId: opts.spaceId ?? childSpace.id,
                  title: opts.title ?? "Valid Title",
                  summary: "",
                  icon: null,
                  trustTier: "owner_authored",
                  visibility: "user",
                  data: opts.data ?? { score: 10 },
                  tags: [],
                  coverBlobId: null,
                  createdAt: "2026-01-01T00:00:00.000Z",
                  updatedAt: "2026-01-01T00:00:00.000Z",
                  files: [],
                },
              ],
              objectLinks: [],
              missingFiles: [],
            }),
          ),
        }),
      ).toString("base64");

    const docsCount = async () =>
      (await instance.kernel.proseTree.listDocumentSummaries(owner.workspaceId, { includeTrashed: true, limit: null })).length;
    const docsBeforeObjChecks = await docsCount();

    // Bad workspace schema type (must fail in preflight BEFORE companion.md is written!)
    await expectInkadeError(
      instance.services.importHub.commitImport(owner, {
        format: "obsidian",
        filename: "bad-score.zip",
        payloadBase64: makeObjZip({ data: { score: "nan" }, includeCompanion: true }),
        conflictPolicy: "rename",
      }),
      { code: "VALIDATION_ERROR" },
    );
    expect(await docsCount()).toBe(docsBeforeObjChecks);
    // Bad space-level inherited schema type (must fail in preflight BEFORE companion.md is written!)
    await expectInkadeError(
      instance.services.importHub.commitImport(owner, {
        format: "obsidian",
        filename: "bad-child.zip",
        payloadBase64: makeObjZip({ data: { score: 5, childCount: "bad" }, includeCompanion: true }),
        conflictPolicy: "rename",
      }),
      { code: "VALIDATION_ERROR" },
    );
    expect(await docsCount()).toBe(docsBeforeObjChecks);
    // Overlong title rejected by createObjectInputSchema before companion.md
    await expectInkadeError(
      instance.services.importHub.commitImport(owner, {
        format: "obsidian",
        filename: "bad-title.zip",
        payloadBase64: makeObjZip({ title: "T".repeat(501), includeCompanion: true }),
        conflictPolicy: "rename",
      }),
      { code: "VALIDATION_ERROR" },
    );
    expect(await docsCount()).toBe(docsBeforeObjChecks);
    // Manifest objectTypes.fields overrides workspace schema before companion.md
    await expectInkadeError(
      instance.services.importHub.commitImport(owner, {
        format: "obsidian",
        filename: "bad-manifest-field.zip",
        payloadBase64: makeObjZip({
          data: { manifestNum: "oops" },
          includeCompanion: true,
          typeFields: [
            {
              key: "manifestNum",
              label: "Manifest Num",
              type: "number",
              options: [],
              showInTable: true,
              showInCard: false,
              requiredByAgent: false,
            },
          ],
        }),
        conflictPolicy: "rename",
      }),
      { code: "VALIDATION_ERROR" },
    );
    expect(await docsCount()).toBe(docsBeforeObjChecks);
    // Agent principal missing requiredByAgent field fails closed before companion.md
    await expectInkadeError(
      instance.services.importHub.commitImport(agentPrincipal, {
        format: "obsidian",
        filename: "agent-missing-req.zip",
        payloadBase64: makeObjZip({ data: {}, spaceId: parentSpace.id, spacePath: "pf-parent", includeCompanion: true }),
        conflictPolicy: "rename",
      }),
      { code: "VALIDATION_ERROR" },
    );
    expect(await docsCount()).toBe(docsBeforeObjChecks);
    // Agent principal WITH requiredByAgent field succeeds
    const validAgentObjRes = await instance.services.importHub.commitImport(agentPrincipal, {
      format: "obsidian",
      filename: "ok-agent-obj.zip",
      payloadBase64: makeObjZip({ data: { score: 42 }, spaceId: parentSpace.id, spacePath: "pf-parent" }),
      conflictPolicy: "rename",
    });
    expect(validAgentObjRes.objectImport?.createdObjectIds).toHaveLength(1);
    // Valid object passes and persists
    const validObjRes = await instance.services.importHub.commitImport(owner, {
      format: "obsidian",
      filename: "ok-obj.zip",
      payloadBase64: makeObjZip({ data: { score: 42, childCount: 7 } }),
      conflictPolicy: "rename",
    });
    expect(validObjRes.objectImport?.createdObjectIds).toHaveLength(1);

    // C) Document violating pending _inkade/document-schemas.json fails preflight before folder/doc creation
    const pendingSchemaZip = zipSync({
      "_inkade/document-schemas.json": enc.encode(
        JSON.stringify({
          version: 1,
          schemas: [
            {
              scopeType: "space",
              spaceSlugPath: "pending-schema-space",
              fields: [
                {
                  key: "rating",
                  label: "Rating",
                  type: "number",
                  options: [],
                  showInTable: true,
                  showInCard: false,
                  requiredByAgent: false,
                },
              ],
            },
          ],
        }),
      ),
      "pending-schema-space/bad.md": enc.encode(
        "---\ntitle: Bad Pending\nkind: article\nrating: nope\n---\n\nbody\n",
      ),
    });
    await expectInkadeError(
      instance.services.importHub.commitImport(owner, {
        format: "obsidian",
        filename: "pending-schema-bad.zip",
        payloadBase64: Buffer.from(pendingSchemaZip).toString("base64"),
        conflictPolicy: "rename",
      }),
      { code: "VALIDATION_ERROR" },
    );
    expect(
      (await instance.kernel.workspaceAuth.listSpaces(owner.workspaceId)).some(
        (s) => s.slug === "pending-schema-space",
      ),
    ).toBe(false);

    // D) Direct assertImportCommitScope calls kill preflight-only mutants without rollback masking
    const allSpaces = await instance.kernel.workspaceAuth.listSpaces(owner.workspaceId);
    const rootSpace = allSpaces.find((s) => s.id === DEFAULT_SPACE_IDS.research)!;
    const makeCtx = (
      bundle: Omit<ParsedImportBundle, "attachmentManifest" | "attachmentRestore"> &
        Partial<Pick<ParsedImportBundle, "attachmentManifest" | "attachmentRestore">>,
      principal: Principal = owner,
    ) => {
      const fullBundle: ParsedImportBundle = {
        attachmentManifest: null,
        attachmentRestore: null,
        ...bundle,
      };
      const postCommit = createPostCommitQueue();
      const deps: ImportServiceDeps = {
        kernel: instance.kernel,
        documentService: instance.services.document,
        attachmentService: instance.services.attachment,
        auditService: instance.services.audit,
        sseHub: instance.sseHub,
      };
      return createImportCommitContext({
        deps,
        principal,
        input: { format: "obsidian", filename: "pf.zip", payloadBase64: "" },
        batchId: asAuditBatchId("bat_pf_direct"),
        transport: AUDIT_TRANSPORTS.byKey.Rest,
        policy: "rename",
        titleOverride: undefined,
        bundle: fullBundle,
        execCtx: createExecutionContext({
          transport: AUDIT_TRANSPORTS.byKey.Rest,
          batchId: asAuditBatchId("bat_pf_direct"),
          postCommit,
        }),
        postCommit,
        commandPipeline: createCommandPipeline({
          kernel: instance.kernel,
          sseHub: instance.sseHub,
          auditService: instance.services.audit,
        }),
        rootSpace,
        allSpaces: [...allSpaces],
        existingDocs: [],
      });
    };

    // Direct space manifest validation: empty slugPath skipped, existing id skipped, overlong name rejected
    await assertImportCommitScope(
      makeCtx({
        docs: [],
        attachments: [],
        schemas: [],
        spaceManifest: [
          { slugPath: "", name: "", slug: "" },
          { id: rootSpace.id, slugPath: "research", name: "N".repeat(200), slug: "research" },
          { id: "spc_valid_kind", slugPath: "valid-kind", name: "Valid Kind", slug: "valid-kind", defaultKind: "article" },
          { id: "spc_blank_slug", slugPath: "blank-slug", name: "Blank Slug", slug: "" },
        ],
        warnings: [],
        manifestDiagnostics: [],
      }),
      null,
    );
    // Owner principal is NOT blocked by requiredByAgent when field is omitted
    await assertImportCommitScope(
      makeCtx(
        { docs: [], attachments: [], schemas: [], warnings: [], manifestDiagnostics: [] },
        owner,
      ),
      {
        manifest: {
          version: 1,
          completeness: "complete",
          objectTypes: [
            {
              typeId: strictType,
              name: "PF Strict",
              pluralName: "PF Stricts",
              icon: null,
              description: "",
              capabilities: [],
              defaultLayout: "table",
              allowAgentWrite: true,
              fields: [],
            },
          ],
          objects: [
            {
              objectId: asObjectId("obj_owner_omit_agent_req"),
              typeId: strictType,
              spacePath: "pf-parent",
              spaceId: parentSpace.id,
              title: "Owner Omit",
              summary: "",
              icon: null,
              trustTier: "owner_authored",
              visibility: "user",
              data: {},
              tags: [],
              coverBlobId: null,
              createdAt: "2026-01-01T00:00:00.000Z",
              updatedAt: "2026-01-01T00:00:00.000Z",
              files: [],
            },
          ],
          objectLinks: [],
          missingFiles: [],
        },
        bytesByArchivePath: new Map(),
      },
    );
    // Invalid workspace-only object schema check on parentSpace (no child space schema)
    await expectInkadeError(
      assertImportCommitScope(
        makeCtx(
          { docs: [], attachments: [], schemas: [], warnings: [], manifestDiagnostics: [] },
          owner,
        ),
        {
          manifest: {
            version: 1,
            completeness: "complete",
            objectTypes: [
              {
                typeId: strictType,
                name: "PF Strict",
                pluralName: "PF Stricts",
                icon: null,
                description: "",
                capabilities: [],
                defaultLayout: "table",
                allowAgentWrite: true,
                fields: [],
              },
            ],
            objects: [
              {
                objectId: asObjectId("obj_ws_only_bad_score"),
                typeId: strictType,
                spacePath: "pf-parent",
                spaceId: parentSpace.id,
                title: "Bad WS Score",
                summary: "",
                icon: null,
                trustTier: "owner_authored",
                visibility: "user",
                data: { score: "not-a-num" },
                tags: [],
                coverBlobId: null,
                createdAt: "2026-01-01T00:00:00.000Z",
                updatedAt: "2026-01-01T00:00:00.000Z",
                files: [],
              },
            ],
            objectLinks: [],
            missingFiles: [],
          },
          bytesByArchivePath: new Map(),
        },
      ),
      { code: "VALIDATION_ERROR" },
    );
    await expectInkadeError(
      assertImportCommitScope(
        makeCtx({
          docs: [],
          attachments: [],
          schemas: [],
          spaceManifest: [{ id: "spc_bad_kind_direct", slugPath: "bad-kind-direct", name: "Bad Kind", slug: "bad-kind-direct", defaultKind: "not-a-kind" as "article" }],
          warnings: [],
          manifestDiagnostics: [],
        }),
        null,
      ),
      { code: "VALIDATION_ERROR" },
    );
    await expectInkadeError(
      assertImportCommitScope(
        makeCtx({
          docs: [],
          attachments: [],
          schemas: [],
          spaceManifest: [{ id: "spc_bad_direct", slugPath: "bad-direct", name: "N".repeat(200), slug: "bad-direct" }],
          warnings: [],
          manifestDiagnostics: [],
        }),
        null,
      ),
      { code: "VALIDATION_ERROR" },
    );

    // Direct standalone object preflight: catches space-chain childCount violation directly
    await expectInkadeError(
      assertImportCommitScope(
        makeCtx({
          docs: [],
          attachments: [],
          schemas: [],
          warnings: [],
          manifestDiagnostics: [],
        }),
        {
          manifest: {
            version: 1,
            completeness: "complete",
            objectTypes: [
              {
                typeId: strictType,
                name: "PF Strict",
                pluralName: "PF Stricts",
                icon: null,
                description: "",
                capabilities: [],
                defaultLayout: "table",
                allowAgentWrite: true,
                fields: [],
              },
            ],
            objects: [
              {
                objectId: asObjectId("obj_direct_bad_child"),
                typeId: strictType,
                spacePath: "pf-parent/pf-child",
                spaceId: childSpace.id,
                title: "Bad Child",
                summary: "",
                icon: null,
                trustTier: "owner_authored",
                visibility: "user",
                data: { score: 10, childCount: "not-a-num" },
                tags: [],
                coverBlobId: null,
                createdAt: "2026-01-01T00:00:00.000Z",
                updatedAt: "2026-01-01T00:00:00.000Z",
                files: [],
              },
            ],
            objectLinks: [],
            missingFiles: [],
          },
          bytesByArchivePath: new Map(),
        },
      ),
      { code: "VALIDATION_ERROR" },
    );

    // Direct doc preflight: catches invalid property against nested folder space schema
    await expectInkadeError(
      assertImportCommitScope(
        makeCtx({
          docs: [
            {
              sourcePath: "pf-parent/PF Child/doc.md",
              workspaceRootSlug: "pf-parent",
              folderSegments: ["PF Child"],
              title: "Bad Props Doc",
              kind: "article",
              markdownBody: "body",
              tags: [],
              properties: { rating: "nope" },
              wikilinks: [],
            } as unknown as ParsedImportDocCandidate,
          ],
          attachments: [],
          schemas: [
            {
              scopeType: "space",
              spaceSlugPath: "pf-parent/pf-child",
              folderPath: "PF Child",
              fields: [
                {
                  key: "rating",
                  label: "Rating",
                  type: "number",
                  options: [],
                  showInTable: true,
                  showInCard: false,
                  requiredByAgent: false,
                },
              ],
            },
          ],
          warnings: [],
          manifestDiagnostics: [],
        }),
        null,
      ),
      { code: "VALIDATION_ERROR" },
    );

    // Direct doc preflight: workspace-level schema from DB + manifest rejects invalid property even for a new manifest root space
    await instance.kernel.object.upsertPropertySchema(owner.workspaceId, {
      entityType: "document",
      scopeType: "workspace",
      fields: [
        {
          key: "wsScore",
          label: "Workspace Score",
          type: "number",
          options: [],
          showInTable: true,
          showInCard: false,
          requiredByAgent: false,
        },
      ],
    });
    await expectInkadeError(
      assertImportCommitScope(
        makeCtx({
          spaceManifest: [
            {
              id: "spc_new_root_ws",
              slugPath: "new-ws-root",
              name: "New WS Root",
              slug: "new-ws-root",
            },
          ],
          docs: [
            {
              sourcePath: "new-ws-root/doc.md",
              workspaceRootSlug: "new-ws-root",
              folderSegments: [],
              title: "Bad Workspace Props Doc",
              kind: "article",
              markdownBody: "body",
              tags: [],
              properties: { wsScore: "definitely-not-a-number" },
              wikilinks: [],
            } as unknown as ParsedImportDocCandidate,
          ],
          attachments: [],
          schemas: [],
          warnings: [],
          manifestDiagnostics: [],
        }),
        null,
      ),
      { code: "VALIDATION_ERROR" },
    );

    // Direct doc preflight: unmatched overwrite validates properties against effective schema (kills L223)
    await expectInkadeError(
      assertImportCommitScope(
        {
          ...makeCtx({
            docs: [
              {
                sourcePath: "pf-parent/unmatched-ow.md",
                workspaceRootSlug: "pf-parent",
                folderSegments: [],
                title: "Unmatched Overwrite Bad Props",
                kind: "article",
                markdownBody: "body",
                tags: [],
                properties: { wsScore: "nope" },
                wikilinks: [],
              } as unknown as ParsedImportDocCandidate,
            ],
            attachments: [],
            schemas: [],
            warnings: [],
            manifestDiagnostics: [],
          }),
          policy: "overwrite",
        },
        null,
      ),
      { code: "VALIDATION_ERROR" },
    );

    // Direct manifest space preflight: explicit invalid icon alone and invalid defaultKind alone (kills L466, L469)
    await expectInkadeError(
      assertImportCommitScope(
        makeCtx({
          spaceManifest: [
            {
              id: "spc_bad_icon",
              slugPath: "bad-icon-space",
              name: "Bad Icon",
              slug: "bad-icon-space",
              icon: "i".repeat(200),
            },
          ],
          docs: [],
          attachments: [],
          schemas: [],
          warnings: [],
          manifestDiagnostics: [],
        }),
        null,
      ),
      { code: "VALIDATION_ERROR" },
    );
    await expectInkadeError(
      assertImportCommitScope(
        makeCtx({
          spaceManifest: [
            {
              id: "spc_bad_kind",
              slugPath: "bad-kind-space",
              name: "Bad Kind",
              slug: "bad-kind-space",
              defaultKind: "invalid_kind" as never,
            },
          ],
          docs: [],
          attachments: [],
          schemas: [],
          warnings: [],
          manifestDiagnostics: [],
        }),
        null,
      ),
      { code: "VALIDATION_ERROR" },
    );
    await expectInkadeError(
      assertImportCommitScope(
        makeCtx({
          spaceManifest: [
            {
              id: "spc_bad_sort",
              slugPath: "bad-sort-space",
              name: "Bad Sort",
              slug: "bad-sort-space",
              sortOrder: 1.5,
            },
          ],
          docs: [],
          attachments: [],
          schemas: [],
          warnings: [],
          manifestDiagnostics: [],
        }),
        null,
      ),
      { code: "VALIDATION_ERROR" },
    );

    // Direct doc preflight: archived folder space is ignored when resolving folder schema (kills L643)
    const archivedChild = await instance.kernel.workspaceAuth.createSpace(owner.workspaceId, {
      parentId: parentSpace.id,
      name: "Archived Folder",
      slug: "archived-folder",
    });
    await instance.kernel.workspaceAuth.archiveSpace(owner.workspaceId, archivedChild.id);
    await instance.kernel.object.upsertPropertySchema(owner.workspaceId, {
      entityType: "document",
      scopeType: "space",
      scopeId: archivedChild.id,
      spaceId: archivedChild.id,
      fields: [
        {
          key: "archivedOnlyNum",
          label: "Archived Only",
          type: "number",
          options: [],
          showInTable: true,
          showInCard: false,
          requiredByAgent: false,
        },
      ],
    });
    const archivedChildBaseCtx = makeCtx({
      docs: [
        {
          sourcePath: "pf-parent/Archived Folder/ok.md",
          workspaceRootSlug: "pf-parent",
          folderSegments: ["Archived Folder"],
          title: "Ignores Archived Schema",
          kind: "article",
          markdownBody: "body",
          tags: [],
          properties: { archivedOnlyNum: "not-a-number" },
          wikilinks: [],
        } as unknown as ParsedImportDocCandidate,
      ],
      attachments: [],
      schemas: [],
      warnings: [],
      manifestDiagnostics: [],
    });
    const archivedChildRecord =
      (
        await instance.kernel.workspaceAuth.listSpaces(owner.workspaceId, {
          includeArchived: true,
        })
      ).find((s) => s.id === archivedChild.id) ?? archivedChild;
    await assertImportCommitScope(
      {
        ...archivedChildBaseCtx,
        allSpaces: [...archivedChildBaseCtx.allSpaces, archivedChildRecord],
      },
      null,
    );

    // Direct standalone object preflight: ignores archived spaceId (kills L546)
    await instance.kernel.object.upsertPropertySchema(owner.workspaceId, {
      entityType: strictType,
      scopeType: "space",
      scopeId: archivedChild.id,
      spaceId: archivedChild.id,
      fields: [
        {
          key: "archivedObjNum",
          label: "Archived Obj Num",
          type: "number",
          options: [],
          showInTable: true,
          showInCard: false,
          requiredByAgent: false,
        },
      ],
    });
    const archivedObjCtx = makeCtx({
      docs: [],
      attachments: [],
      schemas: [],
      warnings: [],
      manifestDiagnostics: [],
    });
    await assertImportCommitScope(
      {
        ...archivedObjCtx,
        allSpaces: [...archivedObjCtx.allSpaces, archivedChildRecord],
      },
      {
        manifest: {
          version: 1,
          completeness: "complete",
          objectTypes: [
            {
              typeId: strictType,
              name: "PF Strict",
              pluralName: "PF Stricts",
              icon: null,
              description: "",
              capabilities: [],
              defaultLayout: "table",
              allowAgentWrite: true,
              fields: [],
            },
          ],
          objects: [
            {
              objectId: asObjectId("obj_archived_space_ignored"),
              typeId: strictType,
              spacePath: "pf-parent",
              spaceId: archivedChildRecord.id,
              title: "Archived Space Ignored",
              summary: "",
              icon: null,
              trustTier: "owner_authored",
              visibility: "user",
              data: { score: 1, archivedObjNum: "not-a-number" },
              tags: [],
              coverBlobId: null,
              createdAt: "2026-01-01T00:00:00.000Z",
              updatedAt: "2026-01-01T00:00:00.000Z",
              files: [],
            },
          ],
          objectLinks: [],
          missingFiles: [],
        },
        bytesByArchivePath: new Map(),
      },
    );

    // Overlong relation label (> 400 chars) rejects with VALIDATION_ERROR instead of silent slice truncation
    await expectInkadeError(
      instance.services.importHub.commitImport(owner, {
        format: "obsidian",
        filename: "overlong-rel-label.zip",
        payloadBase64: Buffer.from(
          zipSync({
            "note.md": new TextEncoder().encode("# Note\n"),
            "_inkade/relations.json": new TextEncoder().encode(
              JSON.stringify({
                version: 1,
                links: [
                  {
                    id: "lnk_overlong_label",
                    srcType: "document",
                    srcId: "doc_1",
                    dstType: "document",
                    dstId: "doc_2",
                    relationKind: "relates_to",
                    label: "L".repeat(401),
                  },
                ],
              }),
            ),
          }),
        ).toString("base64"),
        conflictPolicy: "rename",
      }),
      { code: "VALIDATION_ERROR" },
    );
  });
});
