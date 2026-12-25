import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asProjectId,
  asSpaceId,
  asWorkspaceId,
  InkadeError,
  MCP_TOOLSETS,
  TOKEN_PERMISSIONS,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import {
  createExecutionContext,
  type AuditSink,
  type ExecutionContext,
} from "../application/execution-context.ts";
import type { InkadeServices } from "../services/index.ts";
import {
  createTestApp,
  expectInkadeError,
  makeOwnerPrincipal,
  type TestAppHarness,
} from "../test/harness.ts";
import type { Principal } from "../types.ts";
import { resolveMcpConflictContext } from "./errors.ts";
import {
  createClipUrlSplitHandler,
  createDocsPacksHandlers,
  createPatchDocumentSectionSplitHandler,
  createUpsertDocumentSplitHandler,
} from "./handlers/docs-packs.ts";
import { createWorkItemHandlers } from "./handlers/work-items.ts";
import type { McpToolExecutionDeps } from "./handlers/types.ts";

let harness: TestAppHarness;
const owner = makeOwnerPrincipal();

function mcpCtx(): { readonly ctx: ExecutionContext; readonly sink: AuditSink } {
  const sink: AuditSink = {};
  return { ctx: createExecutionContext({ transport: "mcp", auditSink: sink }), sink };
}

function makeScopedPrincipal(overrides: Partial<Principal["scope"]>): Principal {
  return {
    kind: "token",
    workspaceId: asWorkspaceId(owner.workspaceId),
    tokenId: "tok_hardening" as Principal["kind"] extends "token" ? never : never,
    actorType: "agent",
    scope: {
      permission: TOKEN_PERMISSIONS.byKey.Write,
      spaceIds: "*",
      denyHardDelete: true,
      ...overrides,
    },
  } as unknown as Principal;
}

beforeAll(async () => {
  harness = await createTestApp({
    prefix: "inkade-mcp-mut-hardening-",
    inMemory: true,
    seedMode: "structure_only",
  });
});

afterAll(async () => {
  await harness.cleanup();
});

describe("work-items.ts mutation hardening", () => {
  test("forwards optional parentTaskId, guidanceDocId, targetDate, and externalWorkspaceId only when defined", async () => {
    const deps: McpToolExecutionDeps = {
      services: harness.instance.services,
      kernel: harness.instance.kernel,
      activeToolsets: [...MCP_TOOLSETS.values],
    };
    const handlers = createWorkItemHandlers(deps);

    // L110: manage_task update parentTaskId
    const parent = await handlers.manage_task(
      owner,
      { action: "create", spaceId: DEFAULT_SPACE_IDS.research, title: "Parent Task" },
      mcpCtx().ctx,
    );
    expect(parent.action).toBe("create");
    if (parent.action !== "create" || !parent.task) throw new Error("expected create");
    const parentTask = parent.task;
    const child = await handlers.manage_task(
      owner,
      { action: "create", spaceId: DEFAULT_SPACE_IDS.research, title: "Child Task" },
      mcpCtx().ctx,
    );
    if (child.action !== "create" || !child.task) throw new Error("expected create");
    const childTask = child.task;

    const updatedWithParent = await handlers.manage_task(
      owner,
      {
        action: "update",
        taskId: childTask.id,
        parentTaskId: parentTask.id,
        title: "Child Linked",
      } as Parameters<typeof handlers.manage_task>[1],
      mcpCtx().ctx,
    );
    expect(updatedWithParent.action).toBe("update");
    if (updatedWithParent.action === "update") {
      expect(updatedWithParent.task?.parentTaskId).toBe(parentTask.id);
    }

    const updatedWithoutParent = await handlers.manage_task(
      owner,
      {
        action: "update",
        taskId: childTask.id,
        title: "Child Renamed Only",
      } as Parameters<typeof handlers.manage_task>[1],
      mcpCtx().ctx,
    );
    if (updatedWithoutParent.action === "update") {
      expect(updatedWithoutParent.task?.parentTaskId).toBe(parentTask.id);
    }

    // L208: manage_project update guidanceDocId
    const guidanceDoc = await harness.instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Project Guidance",
      contentMarkdown: "# Guidance\n",
    });
    if (owner.kind === "user") {
      await harness.instance.kernel.proseTree.attestDocumentOwner(
        owner.workspaceId,
        guidanceDoc.id,
        { attestedBy: owner.userId },
      );
    }
    const project = await handlers.manage_project(
      owner,
      { action: "create", spaceId: DEFAULT_SPACE_IDS.research, name: "Hardened Project" },
      mcpCtx().ctx,
    );
    if (project.action !== "create" || !project.project) throw new Error("expected project create");
    const projectId = asProjectId(String(project.project.id));

    const projectWithGuidance = await handlers.manage_project(
      owner,
      {
        action: "update",
        projectId,
        guidanceDocId: guidanceDoc.id,
      },
      mcpCtx().ctx,
    );
    if (projectWithGuidance.action === "update") {
      expect(projectWithGuidance.project?.guidanceDocId).toBe(guidanceDoc.id);
    }

    const projectKeepGuidance = await handlers.manage_project(
      owner,
      {
        action: "update",
        projectId,
        name: "Hardened Project Renamed",
      },
      mcpCtx().ctx,
    );
    if (projectKeepGuidance.action === "update") {
      expect(projectKeepGuidance.project?.guidanceDocId).toBe(guidanceDoc.id);
    }

    // L233: manage_project upsert_milestone update targetDate
    const createdMilestone = await handlers.manage_project(
      owner,
      {
        action: "upsert_milestone",
        projectId,
        name: "M1",
        targetDate: "2027-01-10",
      },
      mcpCtx().ctx,
    );
    if (createdMilestone.action !== "upsert_milestone" || !createdMilestone.milestone) {
      throw new Error("expected milestone");
    }
    const createdMilestoneId = createdMilestone.milestone.id;
    const updatedMilestone = await handlers.manage_project(
      owner,
      {
        action: "upsert_milestone",
        projectId,
        milestoneId: createdMilestoneId,
        targetDate: "2027-02-20",
      } as Parameters<typeof handlers.manage_project>[1],
      mcpCtx().ctx,
    );
    if (updatedMilestone.action === "upsert_milestone") {
      expect(updatedMilestone.milestone?.targetDate).toBe("2027-02-20");
    }
    const keptMilestone = await handlers.manage_project(
      owner,
      {
        action: "upsert_milestone",
        projectId,
        milestoneId: createdMilestoneId,
        name: "M1 Renamed",
      } as Parameters<typeof handlers.manage_project>[1],
      mcpCtx().ctx,
    );
    if (keptMilestone.action === "upsert_milestone") {
      expect(keptMilestone.milestone?.targetDate).toBe("2027-02-20");
    }

    // L319: delegate_task externalWorkspaceId
    const delegated = await handlers.delegate_task(
      owner,
      {
        taskId: parentTask.id as Parameters<typeof handlers.delegate_task>[1]["taskId"],
        adeKind: "codex",
        externalThreadId: "ext-thread-hardening",
        externalWorkspaceId: "ext-ws-hardening",
        force: false,
      } as Parameters<typeof handlers.delegate_task>[1],
      mcpCtx().ctx,
    );
    expect(delegated.binding.externalWorkspaceId).toBe("ext-ws-hardening");
  });
});

describe("docs-packs.ts mutation hardening", () => {
  test("preflightMcpUpsertDocument covers header patch fields, slug validation/conflicts, targetSpace defaultKind, and tagAllowlist deferral", async () => {
    const { services, kernel } = harness.instance;
    const deps: McpToolExecutionDeps = { services, kernel, activeToolsets: [] };
    const splitUpsert = createUpsertDocumentSplitHandler(deps);
    const splitPatch = createPatchDocumentSectionSplitHandler(deps);
    const handlers = createDocsPacksHandlers(deps);

    // Create a space with defaultKind="clip" to kill L163 (`space.id === resolvedSpaceId`).
    const clipSpace = await services.space.createSpace(owner, {
      name: "Clip Default Space",
      slug: "clip-default-hardening",
      defaultKind: "clip",
    });

    // contentMarkdown === undefined skips preflight and returns {}
    const noContentPrepared = await splitUpsert.prepare(
      owner,
      { title: "No body", spaceId: DEFAULT_SPACE_IDS.research, returnContent: false },
      mcpCtx().ctx,
    );
    expect(noContentPrepared).toEqual({});

    // Missing both documentId and spaceId throws VALIDATION_ERROR
    await expectInkadeError(
      splitUpsert.prepare(
        owner,
        { title: "Missing space", contentMarkdown: "# Hi", returnContent: false },
        mcpCtx().ctx,
      ),
      { code: "VALIDATION_ERROR" },
    );

    // Invalid slug normalizes to null -> VALIDATION_ERROR (kills L139)
    await expectInkadeError(
      splitUpsert.prepare(
        owner,
        {
          spaceId: DEFAULT_SPACE_IDS.research,
          slug: "   !!!   ",
          title: "Bad Slug",
          contentMarkdown: "# Hi",
          returnContent: false,
        },
        mcpCtx().ctx,
      ),
      { code: "VALIDATION_ERROR" },
    );

    // Valid doc created in research space for update-by-id & slug-upsert tests
    const existingDoc = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Preflight Target",
      slug: "preflight-target-doc",
      contentMarkdown: "# Target\n\nBody.\n",
      tags: ["initial-tag"],
      sourceUrl: "https://example.com/original",
    });

    // L107/L108/L110: header patch forwarding in prepareUpdateDocument
    const seenPatches: Array<Record<string, unknown>> = [];
    const origPrepareUpdate = services.document.prepareUpdateDocument.bind(services.document);
    const wrappedDeps: McpToolExecutionDeps = {
      ...deps,
      services: {
        ...services,
        document: {
          ...services.document,
          prepareUpdateDocument: async (principal, docId, patch) => {
            seenPatches.push({ docId, ...patch });
            return origPrepareUpdate(principal, docId, patch);
          },
          findActiveDocumentsBySlug: async (principal, slug, spaceId) => {
            if (slug === "dup-slug") {
              return [existingDoc, { ...existingDoc, id: asDocumentId("doc_dup_second") }];
            }
            return services.document.findActiveDocumentsBySlug(principal, slug, spaceId);
          },
        },
        computeJobRunner: {
          ...services.computeJobRunner,
          parseDocument: (markdown) =>
            Promise.resolve({
              title: "Parsed",
              headings: [],
              tags: [],
              links: [],
              tasks: [],
              plainText: markdown,
              byteLength: markdown.length,
            } as unknown as Awaited<ReturnType<typeof services.computeJobRunner.parseDocument>>),
        },
      } as InkadeServices,
    };
    const wrappedSplit = createUpsertDocumentSplitHandler(wrappedDeps);

    // Update by documentId WITH spaceId, tags, sourceUrl
    await wrappedSplit.prepare(
      owner,
      {
        documentId: existingDoc.id,
        spaceId: DEFAULT_SPACE_IDS.projects,
        tags: ["updated-tag"],
        sourceUrl: "https://example.com/updated",
        contentMarkdown: "# Updated\n",
        returnContent: false,
      },
      mcpCtx().ctx,
    );
    expect(seenPatches[0]).toMatchObject({
      docId: existingDoc.id,
      spaceId: DEFAULT_SPACE_IDS.projects,
      tags: ["updated-tag"],
      sourceUrl: "https://example.com/updated",
    });

    // Update by documentId WITHOUT spaceId, tags, sourceUrl
    await wrappedSplit.prepare(
      owner,
      {
        documentId: existingDoc.id,
        contentMarkdown: "# Minimal\n",
        returnContent: false,
      },
      mcpCtx().ctx,
    );
    expect(seenPatches[1]).toEqual({ docId: existingDoc.id });
    expect("spaceId" in seenPatches[1]!).toBe(false);
    expect("tags" in seenPatches[1]!).toBe(false);
    expect("sourceUrl" in seenPatches[1]!).toBe(false);

    // L150: matched.length > 1 throws CONFLICT
    await expectInkadeError(
      wrappedSplit.prepare(
        owner,
        {
          spaceId: DEFAULT_SPACE_IDS.research,
          slug: "dup-slug",
          title: "Dup",
          contentMarkdown: "# Dup\n",
          returnContent: false,
        },
        mcpCtx().ctx,
      ),
      { code: "CONFLICT" },
    );

    // L153: matched.length === 1 calls prepareUpdateDocument on the matched doc
    await wrappedSplit.prepare(
      owner,
      {
        spaceId: DEFAULT_SPACE_IDS.research,
        slug: "preflight-target-doc",
        tags: ["via-slug"],
        contentMarkdown: "# Via Slug\n",
        returnContent: false,
      },
      mcpCtx().ctx,
    );
    expect(seenPatches[2]).toMatchObject({ docId: existingDoc.id, tags: ["via-slug"] });

    // L163: clip-default space vs research(article) space with owner_authored-only token
    const ownerAuthoredOnly = makeScopedPrincipal({
      allowedTrustTiers: ["owner_authored", "agent_authored"],
      spaceIds: [DEFAULT_SPACE_IDS.research, clipSpace.id],
    });
    await expectInkadeError(
      wrappedSplit.prepare(
        ownerAuthoredOnly,
        {
          spaceId: asSpaceId(clipSpace.id),
          title: "Clip Default Should Reject",
          contentMarkdown: "# Untrusted clip default\n",
          returnContent: false,
        },
        mcpCtx().ctx,
      ),
      { code: "FORBIDDEN" },
    );

    // L181: tagAllowlist deferral when explicitTags is empty vs non-empty
    const tagRestricted = makeScopedPrincipal({
      tagAllowlist: ["allowed-tag"],
      spaceIds: [DEFAULT_SPACE_IDS.research],
    });
    // Non-empty contentMarkdown + empty explicitTags + non-empty tagAllowlist -> deferred (succeeds in prepare)
    const deferred = await wrappedSplit.prepare(
      tagRestricted,
      {
        spaceId: DEFAULT_SPACE_IDS.research,
        title: "Deferred Tag Check",
        contentMarkdown: "# Body\n#allowed-tag\n",
        returnContent: false,
      },
      mcpCtx().ctx,
    );
    expect(deferred.preparedMarkdown).toBeDefined();

    // Non-empty explicitTags containing disallowed tag -> NOT deferred (throws FORBIDDEN in prepare)
    await expectInkadeError(
      wrappedSplit.prepare(
        tagRestricted,
        {
          spaceId: DEFAULT_SPACE_IDS.research,
          title: "Disallowed Explicit Tag",
          tags: ["forbidden-tag"],
          contentMarkdown: "# Body\n",
          returnContent: false,
        },
        mcpCtx().ctx,
      ),
      { code: "FORBIDDEN" },
    );

    // Empty contentMarkdown + empty explicitTags + non-empty tagAllowlist -> NOT deferred (throws FORBIDDEN)
    await expectInkadeError(
      wrappedSplit.prepare(
        tagRestricted,
        {
          spaceId: DEFAULT_SPACE_IDS.research,
          title: "Empty Body Tag Check",
          contentMarkdown: "",
          returnContent: false,
        },
        mcpCtx().ctx,
      ),
      { code: "FORBIDDEN" },
    );

    // patch_document_section split handler + inspect_document_revisions single-bound error
    const patchTarget = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Split Patch Doc",
      contentMarkdown: "# Intro\n\nHello.\n",
    });
    const preparedPatch = await splitPatch.prepare(
      owner,
      {
        documentId: patchTarget.id,
        headingPath: ["Intro"],
        mode: "append",
        markdown: "More text.",
        createIfMissing: false,
        returnContent: true,
      },
      mcpCtx().ctx,
    );
    const patchedOut = await splitPatch.commit(
      owner,
      {
        documentId: patchTarget.id,
        headingPath: ["Intro"],
        mode: "append",
        markdown: "More text.",
        createIfMissing: false,
        returnContent: true,
      },
      preparedPatch,
      mcpCtx().ctx,
    );
    expect(patchedOut.document.id).toBe(patchTarget.id);

    await expectInkadeError(
      handlers.inspect_document_revisions(
        owner,
        { documentId: patchTarget.id, fromVersion: 1, limit: 10 },
        mcpCtx().ctx,
      ),
      { code: "VALIDATION_ERROR" },
    );

    // clip_url split handler stamps spaceId when auditSink is present and omits when absent
    const clipSink: AuditSink = {};
    const clipDeps: McpToolExecutionDeps = {
      ...deps,
      services: {
        ...services,
        clipper: {
          ...services.clipper,
          prepareClipIngest: () => Promise.resolve({} as never),
        },
      } as unknown as InkadeServices,
    };
    await createClipUrlSplitHandler(clipDeps).prepare(
      owner,
      {
        url: "https://example.com/a",
        spaceId: DEFAULT_SPACE_IDS.research,
        tags: [],
        mirrorImages: false,
        saveHtmlSnapshot: false,
      },
      createExecutionContext({ transport: "mcp", auditSink: clipSink }),
    );
    expect(clipSink.spaceId).toBe(DEFAULT_SPACE_IDS.research);
  });
});

describe("mcp/errors.ts mutation hardening", () => {
  test("kills logger initialization, expected-miss classification, and hidden conflict guard mutants", async () => {
    const dummyPrincipal = { workspaceId: "ws_1" } as unknown as Principal;

    // L217: defaultConflictSnapshotLogger === null (invoke WITHOUT explicit logger)
    const servicesDbFailNoLogger = {
      artifact: { getArtifact: () => Promise.resolve(null) },
      document: { getDocument: () => Promise.reject(new Error("SQLITE_BUSY no logger")) },
      objects: { getObject: () => Promise.resolve(null) },
    } as unknown as InkadeServices;
    const noLoggerRes = await resolveMcpConflictContext(
      servicesDbFailNoLogger,
      dummyPrincipal,
      new InkadeError("VERSION_CONFLICT", "stale"),
      { documentId: asDocumentId("doc_1"), artifactId: null },
    );
    expect(noLoggerRes).toEqual({});

    const makeCapturingLogger = () => {
      const warnings: Array<{ readonly obj: Record<string, unknown>; readonly msg: string }> = [];
      return {
        warnings,
        logger: {
          warn: (obj: Record<string, unknown>, msg: string) => {
            warnings.push({ obj, msg });
          },
        },
      };
    };

    // L228: non-InkadeError object with code="NOT_FOUND" MUST log warning (`isInkadeError && ...`)
    const fakeCodeCap = makeCapturingLogger();
    await resolveMcpConflictContext(
      {
        artifact: { getArtifact: () => Promise.resolve(null) },
        document: {
          getDocument: () =>
            Promise.reject(Object.assign(new Error("fake"), { code: "NOT_FOUND" })),
        },
        objects: { getObject: () => Promise.resolve(null) },
      } as unknown as InkadeServices,
      dummyPrincipal,
      new InkadeError("VERSION_CONFLICT", "stale"),
      { documentId: asDocumentId("doc_1"), artifactId: null },
      fakeCodeCap.logger,
    );
    expect(fakeCodeCap.warnings).toHaveLength(1);

    // L229: InkadeError NOT_FOUND MUST NOT log warning (kills `||` -> `&&` and NotFound `===` -> `!==`)
    const notFoundCap = makeCapturingLogger();
    await resolveMcpConflictContext(
      {
        artifact: { getArtifact: () => Promise.resolve(null) },
        document: { getDocument: () => Promise.reject(new InkadeError("NOT_FOUND", "missing")) },
        objects: { getObject: () => Promise.resolve(null) },
      } as unknown as InkadeServices,
      dummyPrincipal,
      new InkadeError("VERSION_CONFLICT", "stale"),
      { documentId: asDocumentId("doc_1"), artifactId: null },
      notFoundCap.logger,
    );
    expect(notFoundCap.warnings).toHaveLength(0);

    // L230: InkadeError FORBIDDEN MUST NOT log warning (kills Forbidden `===` -> `!==`)
    const forbiddenCap = makeCapturingLogger();
    await resolveMcpConflictContext(
      {
        artifact: { getArtifact: () => Promise.resolve(null) },
        document: { getDocument: () => Promise.reject(new InkadeError("FORBIDDEN", "denied")) },
        objects: { getObject: () => Promise.resolve(null) },
      } as unknown as InkadeServices,
      dummyPrincipal,
      new InkadeError("VERSION_CONFLICT", "stale"),
      { documentId: asDocumentId("doc_1"), artifactId: null },
      forbiddenCap.logger,
    );
    expect(forbiddenCap.warnings).toHaveLength(0);

    // Unexpected InkadeError INTERNAL_ERROR MUST log warning
    const internalCap = makeCapturingLogger();
    await resolveMcpConflictContext(
      {
        artifact: { getArtifact: () => Promise.resolve(null) },
        document: { getDocument: () => Promise.reject(new InkadeError("INTERNAL_ERROR", "boom")) },
        objects: { getObject: () => Promise.resolve(null) },
      } as unknown as InkadeServices,
      dummyPrincipal,
      new InkadeError("VERSION_CONFLICT", "stale"),
      { documentId: asDocumentId("doc_1"), artifactId: null },
      internalCap.logger,
    );
    expect(internalCap.warnings).toHaveLength(1);

    // L352: hidden FORBIDDEN error with PENDING_BLOCK_NOT_FOUND reason MUST return {} (`!isInkadeError || isHidden...`)
    let docCalled = false;
    const hiddenVersionConflict = await resolveMcpConflictContext(
      {
        artifact: { getArtifact: () => Promise.resolve(null) },
        document: {
          getDocument: () => {
            docCalled = true;
            return Promise.resolve(null);
          },
        },
        objects: { getObject: () => Promise.resolve(null) },
      } as unknown as InkadeServices,
      dummyPrincipal,
      new InkadeError("FORBIDDEN", "hidden conflict", {
        hiddenResource: true,
        hiddenResourceType: "document",
        reason: "PENDING_BLOCK_NOT_FOUND",
      }),
      { documentId: asDocumentId("doc_secret"), artifactId: null },
    );
    expect(hiddenVersionConflict).toEqual({});
    expect(docCalled).toBe(false);
  });
});
