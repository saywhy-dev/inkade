import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  asProjectId,
  asSpaceId,
  asTaskId,
  asUserId,
  asWorkspaceId,
  InkadeError,
  type DocumentRecord,
  type EntityRef,
  type OutlineNode,
  type ProjectRecord,
  type Space,
  type SpaceId,
  type TaskRecord,
  type TokenScope,
  type WorkspaceId,
} from "@inkade/core";
import {
  createInkadeDbKernel,
  createSqliteDatabase,
  DEFAULT_SPACE_IDS,
  seedDefaultWorkspace,
  type BatchLoadedEntityTarget,
  type InkadeDbKernel,
} from "@inkade/db";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { Principal } from "../types.ts";
import {
  authorizeTargetEntity,
  batchLoadEntityTargets,
  evaluateLoadedTargetAccess,
  loadEntityTargetRecord,
  publishTargetEntityChanged,
  toLoadedScopeTarget,
  type PolymorphicTargetKernel,
} from "./entity-target-auth.ts";

const WORKSPACE_ID = asWorkspaceId("ws_entity_target_auth");
const SPACE_ID = asSpaceId("spc_entity_target_auth");
const DOC_ID = asDocumentId("doc_entity_target_auth");
const NODE_ID = asOutlineNodeId("nod_entity_target_auth");
const TASK_ID = asTaskId("tsk_entity_target_auth");
const PROJECT_ID = asProjectId("prj_entity_target_auth");
const NOW = "2026-01-01T00:00:00.000Z";
const ALL_SPACES: readonly Space[] = [
  {
    id: SPACE_ID,
    workspaceId: WORKSPACE_ID,
    parentId: null,
    slug: "entity-target-auth",
    name: "Entity target auth",
    sortOrder: 0,
    archivedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    icon: null,
    color: null,
    defaultKind: null,
    guidanceDocId: null,
  },
];

function makePrincipal(
  scope: Partial<TokenScope> = {},
  workspaceId: WorkspaceId = WORKSPACE_ID,
): Principal {
  const userId = asUserId("usr_entity_target_auth");
  return {
    kind: "user",
    userId,
    workspaceId,
    workspaceRole: "admin",
    scope: {
      permission: "admin",
      spaceIds: "*",
      includeDescendants: true,
      denyHardDelete: true,
      ...scope,
    },
    actorType: "human",
    actorId: userId,
  };
}

function makeDocument(overrides: Partial<DocumentRecord> = {}): DocumentRecord {
  return {
    id: DOC_ID,
    workspaceId: WORKSPACE_ID,
    spaceId: SPACE_ID,
    kind: "article",
    visibility: "user",
    trustTier: "owner_authored",
    title: "Document title",
    slug: "document-title",
    dailyDate: null,
    excerpt: "",
    sourceUrl: null,
    sourceMeta: null,
    properties: null,
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    tags: ["doc-tag"],
    ...overrides,
  } as DocumentRecord;
}

function makeOutlineNode(overrides: Partial<OutlineNode> = {}): OutlineNode {
  return {
    id: NODE_ID,
    documentId: DOC_ID,
    parentNodeId: null,
    orderKey: "a0",
    contentMarkdown: "Node title",
    contentText: "Node title",
    checked: null,
    collapsed: false,
    authorType: "human",
    authorId: null,
    sourceBindingId: null,
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
    noteMarkdown: "",
    noteText: "",
    mirrorOfNodeId: null,
    mirrorCount: null,
    rolledOverToDocId: null,
    embeddedEntity: null,
    ...overrides,
  };
}

function makeTask(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    id: TASK_ID,
    workspaceId: WORKSPACE_ID,
    spaceId: SPACE_ID,
    title: "Task title",
    trustTier: "agent_authored",
    tags: ["task-tag"],
    trashedAt: null,
    ...overrides,
  } as TaskRecord;
}

function makeProject(overrides: Partial<ProjectRecord> = {}): ProjectRecord {
  return {
    id: PROJECT_ID,
    workspaceId: WORKSPACE_ID,
    spaceId: SPACE_ID,
    name: "Project title",
    archivedAt: null,
    ...overrides,
  } as ProjectRecord;
}

interface KernelFixtures {
  readonly document?: DocumentRecord | undefined;
  readonly node?: OutlineNode | undefined;
  readonly task?: TaskRecord | undefined;
  readonly project?: ProjectRecord | undefined;
  readonly nodeDocumentId?: DocumentRecord["id"] | null | undefined;
  readonly projectTags?: readonly string[] | undefined;
}

function createKernelStore(fixtures: KernelFixtures = {}) {
  const calls = {
    getDocumentById: 0,
    findDocumentIdByNodeId: 0,
    getOutlineNodeById: 0,
    getTaskById: 0,
    getProjectById: 0,
    listTagsForEntity: 0,
  };
  const document = fixtures.document ?? makeDocument();
  const node = fixtures.node ?? makeOutlineNode();
  const task = fixtures.task ?? makeTask();
  const project = fixtures.project ?? makeProject();
  const nodeDocumentId =
    fixtures.nodeDocumentId === undefined ? DOC_ID : fixtures.nodeDocumentId;

  const kernel: PolymorphicTargetKernel = {
    proseTree: {
      getDocumentById: () => {
        calls.getDocumentById += 1;
        return Promise.resolve(document);
      },
      findDocumentIdByNodeId: () => {
        calls.findDocumentIdByNodeId += 1;
        return Promise.resolve(nodeDocumentId);
      },
      getOutlineNodeById: () => {
        calls.getOutlineNodeById += 1;
        return Promise.resolve(node);
      },
    } as unknown as InkadeDbKernel["proseTree"],
    work: {
      getTaskById: () => {
        calls.getTaskById += 1;
        return Promise.resolve(task);
      },
      getProjectById: () => {
        calls.getProjectById += 1;
        return Promise.resolve(project);
      },
    } as unknown as InkadeDbKernel["work"],
    object: {
      listTagsForEntity: () => {
        calls.listTagsForEntity += 1;
        return Promise.resolve(fixtures.projectTags ?? ["project-tag"]);
      },
      batchLoadEntityTargets: (
        _workspaceId: WorkspaceId,
        targets: readonly EntityRef[],
      ): Promise<ReadonlyMap<string, BatchLoadedEntityTarget>> => {
        const loaded = new Map<string, BatchLoadedEntityTarget>();
        for (const target of targets) {
          const key = `${target.entityType}:${target.entityId}`;
          if (loaded.has(key)) continue;
          if (target.entityType === "document" && target.entityId === document.id) {
            calls.getDocumentById += 1;
            loaded.set(key, {
              target,
              spaceId: document.spaceId,
              scopeEntityType: "document",
              entitySubtype: document.kind,
              tags: document.tags,
              trustTier: document.trustTier,
              title: document.title,
              trashed: document.trashedAt !== null,
              document,
            });
          } else if (target.entityType === "task" && target.entityId === task.id) {
            calls.getTaskById += 1;
            loaded.set(key, {
              target,
              spaceId: task.spaceId,
              scopeEntityType: "task",
              tags: task.tags,
              trustTier: task.trustTier,
              title: task.title,
              trashed: task.trashedAt !== null,
              task,
            });
          } else if (target.entityType === "project" && target.entityId === project.id) {
            calls.getProjectById += 1;
            loaded.set(key, {
              target,
              spaceId: project.spaceId,
              scopeEntityType: "project",
              tags: fixtures.projectTags ?? ["project-tag"],
              title: project.name,
              trashed: false,
              project,
            });
          }
        }
        return Promise.resolve(loaded);
      },
    } as unknown as InkadeDbKernel["object"],
    getCachedWorkspaceSpaces: () => Promise.resolve(ALL_SPACES),
  };
  return { kernel, calls };
}

async function expectInkadeError(
  promise: Promise<unknown>,
  code: "NOT_FOUND" | "FORBIDDEN" | "VALIDATION_ERROR",
  message?: string,
): Promise<InkadeError> {
  let caught: unknown;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(InkadeError);
  const inkadeError = caught as InkadeError;
  expect(inkadeError.code).toBe(code);
  if (message !== undefined) expect(inkadeError.message).toBe(message);
  return inkadeError;
}

describe("entity-target-auth", () => {
  test("authorizes document, task, and project targets with their scope metadata", async () => {
    const { kernel } = createKernelStore();

    const document = await authorizeTargetEntity(
      kernel,
      makePrincipal(),
      { entityType: "document", entityId: DOC_ID },
      "read",
      { allSpaces: ALL_SPACES },
    );
    expect(document.loaded.scopeEntityType).toBe("document");
    expect(document.loaded.entitySubtype).toBe("article");
    expect(document.loaded.title).toBe("Document title");
    expect(document.loaded.trustTier).toBe("owner_authored");
    expect(toLoadedScopeTarget(document.loaded)).toEqual({
      entityType: "document",
      spaceId: SPACE_ID,
      tags: ["doc-tag"],
      trustTier: "owner_authored",
    });
    expect(document.allSpaces).toBe(ALL_SPACES);

    const task = await authorizeTargetEntity(
      kernel,
      makePrincipal(),
      { entityType: "task", entityId: TASK_ID },
      "write",
      { allSpaces: ALL_SPACES },
    );
    expect(task.loaded.scopeEntityType).toBe("task");
    expect(task.loaded.trustTier).toBe("agent_authored");
    expect(task.loaded.title).toBe("Task title");
    expect(task.loaded.task?.id).toBe(TASK_ID);

    const project = await authorizeTargetEntity(
      kernel,
      makePrincipal(),
      { entityType: "project", entityId: PROJECT_ID },
      "read",
      { allSpaces: ALL_SPACES },
    );
    expect(project.loaded.scopeEntityType).toBe("project");
    expect(project.loaded.title).toBe("Project title");
    expect(project.loaded.project?.id).toBe(PROJECT_ID);
  });

  test("maps outline_node to document scope and hides deleted nodes or trashed documents", async () => {
    const active = createKernelStore();
    const activeResult = await authorizeTargetEntity(
      active.kernel,
      makePrincipal(),
      { entityType: "outline_node", entityId: NODE_ID },
      "read",
      { allSpaces: ALL_SPACES },
    );
    expect(active.calls.getOutlineNodeById).toBe(1);
    expect(active.calls.getDocumentById).toBe(1);
    expect(activeResult.loaded.scopeEntityType).toBe("document");
    expect(activeResult.loaded.entitySubtype).toBe("article");
    expect(activeResult.loaded.title).toBe("Node title");
    expect(activeResult.loaded.trashed).toBe(false);
    expect(activeResult.loaded.trustTier).toBe("owner_authored");

    for (const fixtures of [
      { node: makeOutlineNode({ deletedAt: NOW }) },
      { document: makeDocument({ trashedAt: NOW }) },
    ]) {
      const trashed = createKernelStore(fixtures);
      const target = { entityType: "outline_node", entityId: NODE_ID } as const;
      await expectInkadeError(
        authorizeTargetEntity(trashed.kernel, makePrincipal(), target, "read", { allSpaces: ALL_SPACES }),
        "NOT_FOUND",
      );
      const allowed = await authorizeTargetEntity(
        trashed.kernel,
        makePrincipal(),
        target,
        "read",
        { allSpaces: ALL_SPACES, allowTrashed: true },
      );
      expect(allowed.loaded.trashed).toBe(true);
      expect(allowed.loaded.title).toBe("Node title");
    }
  });

  test("honours allowTrashed, hideUnseen, and trust-tier scope on loaded targets", async () => {
    const trashed = createKernelStore({ document: makeDocument({ trashedAt: NOW }) });
    const target = { entityType: "document", entityId: DOC_ID } as const;
    await expectInkadeError(
      authorizeTargetEntity(trashed.kernel, makePrincipal(), target, "read", { allSpaces: ALL_SPACES }),
      "NOT_FOUND",
    );
    const allowed = await authorizeTargetEntity(
      trashed.kernel,
      makePrincipal(),
      target,
      "read",
      { allSpaces: ALL_SPACES, allowTrashed: true },
    );
    expect(allowed.loaded.trashed).toBe(true);

    const trustScoped = createKernelStore();
    await expectInkadeError(
      authorizeTargetEntity(
        trustScoped.kernel,
        makePrincipal({ allowedTrustTiers: ["external_clip"] }),
        target,
        "read",
        { allSpaces: ALL_SPACES },
      ),
      "NOT_FOUND",
    );
    const trusted = await authorizeTargetEntity(
      trustScoped.kernel,
      makePrincipal({ allowedTrustTiers: ["owner_authored"] }),
      target,
      "read",
      { allSpaces: ALL_SPACES },
    );
    expect(trusted.loaded.trustTier).toBe("owner_authored");

    const hiddenScope = makePrincipal({
      permission: "read",
      allowedEntityTypes: ["document"],
    });
    const hidden = await expectInkadeError(
      authorizeTargetEntity(
        trustScoped.kernel,
        hiddenScope,
        target,
        "write",
        { allSpaces: ALL_SPACES, hideUnseen: true },
      ),
      "NOT_FOUND",
      "Resource not found",
    );
    expect(hidden.details).toBeUndefined();
    const forbidden = await expectInkadeError(
      authorizeTargetEntity(
        trustScoped.kernel,
        hiddenScope,
        target,
        "write",
        { allSpaces: ALL_SPACES },
      ),
      "FORBIDDEN",
    );
    expect(forbidden.details?.hiddenResource).toBe(true);
  });

  test("queries project entity tags exactly once even with a tag allowlist", async () => {
    const { kernel, calls } = createKernelStore({ projectTags: ["project-tag"] });
    const result = await authorizeTargetEntity(
      kernel,
      makePrincipal({ tagAllowlist: ["project-tag"] }),
      { entityType: "project", entityId: PROJECT_ID },
      "read",
      { allSpaces: ALL_SPACES },
    );
    expect(calls.listTagsForEntity).toBe(1);
    expect(result.loaded.tags).toEqual(["project-tag"]);
  });

  test("batchLoadEntityTargets deduplicates repeated entity refs", async () => {
    const { kernel, calls } = createKernelStore();
    const targets: readonly EntityRef[] = [
      { entityType: "document", entityId: DOC_ID },
      { entityType: "task", entityId: TASK_ID },
      { entityType: "document", entityId: DOC_ID },
      { entityType: "project", entityId: PROJECT_ID },
      { entityType: "task", entityId: TASK_ID },
    ];
    const loaded = await batchLoadEntityTargets(kernel, WORKSPACE_ID, targets);
    expect(loaded.size).toBe(3);
    expect(calls.getDocumentById).toBe(1);
    expect(calls.getTaskById).toBe(1);
    expect(calls.getProjectById).toBe(1);
    expect(loaded.get("document:doc_entity_target_auth")?.title).toBe("Document title");
  });

  test("reports unsupported entity types with the supplied context", async () => {
    const { kernel } = createKernelStore();
    const target: EntityRef = { entityType: "space", entityId: SPACE_ID };
    await expectInkadeError(
      loadEntityTargetRecord(kernel, WORKSPACE_ID, target),
      "VALIDATION_ERROR",
      'Entity type "space" is not supported for thread/wake operations',
    );
    await expectInkadeError(
      authorizeTargetEntity(
        kernel,
        makePrincipal(),
        target,
        "read",
        { allSpaces: ALL_SPACES, unsupportedContext: "briefing targets" },
      ),
      "VALIDATION_ERROR",
      'Entity type "space" is not supported for briefing targets',
    );
  });

  test("publishes trust tier in SSE events for non-document targets", async () => {
    const active = createKernelStore();
    const { loaded } = await authorizeTargetEntity(
      active.kernel,
      makePrincipal(),
      { entityType: "outline_node", entityId: NODE_ID },
      "read",
      { allSpaces: ALL_SPACES },
    );
    const published: unknown[] = [];
    const sseHub = {
      publish: (event: unknown) => {
        published.push(event);
      },
    } as unknown as SseHub;
    publishTargetEntityChanged(
      sseHub,
      { workspaceId: WORKSPACE_ID, actorType: "human" },
      loaded,
      { entity: "outline_node", action: "updated" },
    );
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({
      entityType: "outline_node",
      trustTier: "owner_authored",
      spaceId: SPACE_ID,
    });
  });
});

interface SqliteTargetHarness {
  readonly kernel: InkadeDbKernel;
  readonly workspaceId: WorkspaceId;
  readonly spaceId: SpaceId;
  readonly statementCount: () => number;
  readonly executedSql: () => readonly string[];
  readonly resetStatements: () => void;
  readonly close: () => void;
}

/**
 * Real in-memory SQLite behind the production kernel, with `sqlite.prepare` / `sqlite.query`
 * instrumented so a test can bound how many physical statements a batch actually executes.
 *
 * Drizzle keeps the `Database` handle it was constructed with, so patching the two entry points
 * on that same object catches both Drizzle builders and raw `ctx.sqlite.query(...)` SQL. Bun's
 * `query()` internally prepares its statement, so a query-scoped guard prevents counting one
 * logical statement twice.
 */
async function createSqliteTargetHarness(): Promise<SqliteTargetHarness> {
  const { sqlite, db } = createSqliteDatabase(":memory:");
  let statements = 0;
  const executed: string[] = [];
  let insideQuery = false;
  const record = (sql: string): void => {
    statements += 1;
    executed.push(sql);
  };
  const prepareStatement = sqlite.prepare.bind(sqlite);
  const queryStatement = sqlite.query.bind(sqlite);
  const instrumented = sqlite as unknown as {
    prepare: (sql: string) => unknown;
    query: (sql: string) => unknown;
  };
  instrumented.prepare = (sql) => {
    if (!insideQuery) record(sql);
    return prepareStatement(sql);
  };
  instrumented.query = (sql) => {
    record(sql);
    insideQuery = true;
    try {
      return queryStatement(sql);
    } finally {
      insideQuery = false;
    }
  };
  const kernel = createInkadeDbKernel(sqlite, db, { slowThresholdMs: 60_000 });
  const { workspace } = await seedDefaultWorkspace(kernel, { mode: "structure_only" });
  return {
    kernel,
    workspaceId: workspace.id,
    spaceId: DEFAULT_SPACE_IDS.research,
    statementCount: () => statements,
    executedSql: () => executed,
    resetStatements: () => {
      statements = 0;
      executed.length = 0;
    },
    close: () => sqlite.close(),
  };
}

/** Largest `IN (...)` bound-parameter group in the executed SQL (SQLite's variable-limit guard). */
function largestBoundParameterGroup(sqlStatements: readonly string[]): number {
  let largest = 0;
  for (const sql of sqlStatements) {
    for (const match of sql.matchAll(/\(([^()]*)\)/g)) {
      const bound = (match[1] ?? "").split("?").length - 1;
      if (bound > largest) largest = bound;
    }
  }
  return largest;
}

interface MixedSqliteTargets {
  readonly refs: readonly EntityRef[];
  readonly firstDocument: DocumentRecord;
  readonly firstNode: OutlineNode;
  readonly firstTask: TaskRecord;
  readonly firstProject: ProjectRecord;
}

async function seedMixedSqliteTargets(
  harness: SqliteTargetHarness,
  perType: number,
): Promise<MixedSqliteTargets> {
  const { kernel, workspaceId, spaceId } = harness;
  const refs: EntityRef[] = [];
  let firstDocument: DocumentRecord | null = null;
  let firstNode: OutlineNode | null = null;
  let firstTask: TaskRecord | null = null;
  let firstProject: ProjectRecord | null = null;
  await kernel.withTx(async () => {
    for (let index = 0; index < perType; index += 1) {
      const document = await kernel.proseTree.createDocument(workspaceId, {
        spaceId,
        kind: "article",
        title: `Batch document ${index}`,
        tags: index % 2 === 0 ? ["alpha"] : ["beta"],
      });
      const node = await kernel.proseTree.createOutlineNode(workspaceId, {
        documentId: document.id,
        parentNodeId: null,
        contentMarkdown: `Batch node ${index}`,
      });
      const task = await kernel.work.createTask(workspaceId, {
        spaceId,
        title: `Batch task ${index}`,
        tags: ["alpha"],
      });
      const project = await kernel.work.createProject(workspaceId, {
        spaceId,
        name: `Batch project ${index}`,
        slug: `batch-project-${index}`,
        keyPrefix: `B${index}`,
      });
      refs.push(
        { entityType: "document", entityId: document.id },
        { entityType: "outline_node", entityId: node.id },
        { entityType: "task", entityId: task.id },
        { entityType: "project", entityId: project.id },
      );
      firstDocument ??= document;
      firstNode ??= node;
      firstTask ??= task;
      firstProject ??= project;
    }
  });
  if (!firstDocument || !firstNode || !firstTask || !firstProject) {
    throw new Error("seedMixedSqliteTargets requires perType >= 1");
  }
  return { refs, firstDocument, firstNode, firstTask, firstProject };
}

describe("entity-target-auth · real SQLite batch loading", () => {
  test("loads 500 mixed targets in a bounded number of SQL statements", async () => {
    const harness = await createSqliteTargetHarness();
    try {
      const { kernel, workspaceId, spaceId } = harness;
      const seeded = await seedMixedSqliteTargets(harness, 125);
      expect(seeded.refs).toHaveLength(500);

      harness.resetStatements();
      const loaded = await batchLoadEntityTargets(kernel, workspaceId, [
        ...seeded.refs,
        ...seeded.refs.slice(0, 25),
      ]);
      const sqlCount = harness.statementCount();

      expect(loaded.size).toBe(500);
      expect(sqlCount).toBeLessThanOrEqual(6);
      expect(harness.executedSql()).toHaveLength(sqlCount);
      expect(seeded.refs.every((ref) => loaded.has(`${ref.entityType}:${ref.entityId}`))).toBe(true);

      const document = loaded.get(`document:${seeded.firstDocument.id}`);
      expect(document?.spaceId).toBe(spaceId);
      expect(document?.scopeEntityType).toBe("document");
      expect(document?.entitySubtype).toBe("article");
      expect(document?.tags).toEqual(["alpha"]);
      expect(document?.trustTier).toBe("owner_authored");

      const node = loaded.get(`outline_node:${seeded.firstNode.id}`);
      expect(node?.scopeEntityType).toBe("document");
      expect(node?.spaceId).toBe(spaceId);
      expect(node?.tags).toEqual(["alpha"]);
      expect(node?.title).toBe("Batch node 0");

      expect(loaded.get(`task:${seeded.firstTask.id}`)?.scopeEntityType).toBe("task");
      expect(loaded.get(`task:${seeded.firstTask.id}`)?.tags).toEqual(["alpha"]);
      expect(loaded.get(`project:${seeded.firstProject.id}`)?.scopeEntityType).toBe("project");
      expect(loaded.get(`project:${seeded.firstProject.id}`)?.trashed).toBe(false);
    } finally {
      harness.close();
    }
  });

  test("chunks more than 500 targets under SQLite variable limits and returns every entry", async () => {
    const harness = await createSqliteTargetHarness();
    try {
      const { kernel, workspaceId, spaceId } = harness;
      const refs: EntityRef[] = [];
      const seededDocuments: DocumentRecord[] = [];
      await kernel.withTx(async () => {
        for (let index = 0; index < 520; index += 1) {
          const document = await kernel.proseTree.createDocument(workspaceId, {
            spaceId,
            kind: "article",
            title: `Chunked document ${index}`,
            tags: ["chunked"],
          });
          refs.push({ entityType: "document", entityId: document.id });
          seededDocuments.push(document);
        }
      });
      const lastDocument = seededDocuments[seededDocuments.length - 1];
      if (!lastDocument) throw new Error("expected a seeded document");

      harness.resetStatements();
      const loaded = await batchLoadEntityTargets(kernel, workspaceId, refs);
      const sqlCount = harness.statementCount();

      expect(loaded.size).toBe(520);
      expect(sqlCount).toBeLessThanOrEqual(6);
      expect(refs.every((ref) => loaded.has(`${ref.entityType}:${ref.entityId}`))).toBe(true);
      // No single `IN (...)` group may exceed the 500-id chunk, or a larger batch would hit
      // SQLite's bound-variable cap instead of being split across safe statements.
      expect(largestBoundParameterGroup(harness.executedSql())).toBeLessThanOrEqual(500);
      expect(loaded.get(`document:${lastDocument.id}`)?.tags).toEqual(["chunked"]);
      expect(loaded.get(`document:${lastDocument.id}`)?.trashed).toBe(false);
    } finally {
      harness.close();
    }
  });

  test("makes outline_node inherit its parent document scope metadata and fail closed on trash", async () => {
    const harness = await createSqliteTargetHarness();
    try {
      const { kernel, workspaceId, spaceId } = harness;
      const principal = makePrincipal({}, workspaceId);
      const allSpaces = await kernel.getCachedWorkspaceSpaces(workspaceId);
      const parent = await kernel.proseTree.createDocument(
        workspaceId,
        {
          spaceId,
          kind: "article",
          title: "Parent article",
          contentMarkdown: "# Parent",
          tags: ["parent-tag"],
        },
        { trustTier: "agent_authored" },
      );
      const trashedNode = await kernel.proseTree.createOutlineNode(workspaceId, {
        documentId: parent.id,
        parentNodeId: null,
        contentMarkdown: "Soft-deleted node",
      });
      const nestedNode = await kernel.proseTree.createOutlineNode(workspaceId, {
        documentId: parent.id,
        parentNodeId: null,
        contentMarkdown: "Inherited node",
      });
      const nodeRef = (entityId: string): EntityRef => ({ entityType: "outline_node", entityId });
      const inheritedKey = `outline_node:${nestedNode.id}`;

      const active = await batchLoadEntityTargets(kernel, workspaceId, [
        nodeRef(trashedNode.id),
        nodeRef(nestedNode.id),
      ]);
      const inherited = active.get(inheritedKey);
      expect(inherited?.scopeEntityType).toBe("document");
      expect(inherited?.spaceId).toBe(spaceId);
      expect(inherited?.tags).toEqual(["parent-tag"]);
      expect(inherited?.trustTier).toBe("agent_authored");
      expect(inherited?.entitySubtype).toBe("article");
      expect(inherited?.title).toBe("Inherited node");
      expect(inherited?.trashed).toBe(false);
      expect(evaluateLoadedTargetAccess(principal, inherited, "read", allSpaces)).toBe(true);

      await kernel.proseTree.softDeleteOutlineNode(workspaceId, parent.id, trashedNode.id);
      const afterNodeTrash = await batchLoadEntityTargets(kernel, workspaceId, [
        nodeRef(trashedNode.id),
        nodeRef(nestedNode.id),
      ]);
      const deletedNode = afterNodeTrash.get(`outline_node:${trashedNode.id}`);
      expect(deletedNode?.trashed).toBe(true);
      expect(deletedNode?.spaceId).toBe(spaceId);
      expect(evaluateLoadedTargetAccess(principal, deletedNode, "read", allSpaces)).toBe(false);
      expect(evaluateLoadedTargetAccess(principal, afterNodeTrash.get(inheritedKey), "read", allSpaces)).toBe(true);

      await kernel.proseTree.trashDocument(workspaceId, parent.id);
      const afterParentTrash = await batchLoadEntityTargets(kernel, workspaceId, [
        nodeRef(nestedNode.id),
        { entityType: "document", entityId: parent.id },
      ]);
      const orphaned = afterParentTrash.get(inheritedKey);
      expect(orphaned?.trashed).toBe(true);
      expect(orphaned?.tags).toEqual(["parent-tag"]);
      expect(evaluateLoadedTargetAccess(principal, orphaned, "read", allSpaces)).toBe(false);
      expect(afterParentTrash.get(`document:${parent.id}`)?.trashed).toBe(true);
    } finally {
      harness.close();
    }
  });

  test("batches project entity_tags and matches authorizeTargetEntity under tagAllowlist", async () => {
    const harness = await createSqliteTargetHarness();
    try {
      const { kernel, workspaceId, spaceId } = harness;
      const principal = makePrincipal({ permission: "read", tagAllowlist: ["allowed-tag"] }, workspaceId);
      const allSpaces = await kernel.getCachedWorkspaceSpaces(workspaceId);
      const projects: { readonly project: ProjectRecord; readonly tags: readonly string[] }[] = [];
      const specs: readonly { readonly name: string; readonly tags: readonly string[] }[] = [
        { name: "Allowed project", tags: ["allowed-tag", "shared-tag"] },
        { name: "Denied project", tags: ["denied-tag"] },
        { name: "Untagged project", tags: [] },
      ];
      for (const [index, spec] of specs.entries()) {
        const project = await kernel.work.createProject(workspaceId, {
          spaceId,
          name: spec.name,
          slug: `tag-scoped-project-${index}`,
          keyPrefix: `T${index}`,
        });
        for (const tag of spec.tags) {
          await kernel.object.attachTag(
            workspaceId,
            spaceId,
            { entityType: "project", entityId: project.id },
            tag,
          );
        }
        projects.push({ project, tags: spec.tags });
      }
      const refs: readonly EntityRef[] = projects.map(({ project }) => ({
        entityType: "project",
        entityId: project.id,
      }));

      harness.resetStatements();
      const loaded = await batchLoadEntityTargets(kernel, workspaceId, refs);
      expect(loaded.size).toBe(3);
      expect(harness.statementCount()).toBeLessThanOrEqual(6);
      for (const { project, tags } of projects) {
        expect(loaded.get(`project:${project.id}`)?.tags).toEqual(tags);
      }

      const decisions: boolean[] = [];
      for (const { project } of projects) {
        const key = `project:${project.id}`;
        const batchDecision = evaluateLoadedTargetAccess(principal, loaded.get(key), "read", allSpaces);
        let authorizeDecision = true;
        try {
          await authorizeTargetEntity(
            kernel,
            principal,
            { entityType: "project", entityId: project.id },
            "read",
            { allSpaces },
          );
        } catch (error) {
          expect(error).toBeInstanceOf(InkadeError);
          expect((error as InkadeError).code).toBe("NOT_FOUND");
          authorizeDecision = false;
        }
        expect(batchDecision).toBe(authorizeDecision);
        decisions.push(batchDecision);
      }
      expect(decisions).toEqual([true, false, false]);
    } finally {
      harness.close();
    }
  });
});

describe("entity-target-auth · custom objects", () => {
  test("batch-loads custom:* objects with six-mouth scope metadata", async () => {
    const harness = await createSqliteTargetHarness();
    try {
      const { kernel, workspaceId, spaceId } = harness;
      await kernel.object.createObjectType(workspaceId, {
        typeId: "custom:media_asset",
        name: "Media asset",
        pluralName: "Media assets",
        allowAgentWrite: true,
      });
      const object = await kernel.object.createObject(workspaceId, {
        typeId: "custom:media_asset",
        spaceId,
        title: "Scoped asset",
      });
      await kernel.object.attachTag(
        workspaceId,
        spaceId,
        { entityType: "custom:media_asset", entityId: object.id },
        "allowed-tag",
      );

      const ref: EntityRef = { entityType: "custom:media_asset", entityId: object.id };
      const loaded = await batchLoadEntityTargets(kernel, workspaceId, [ref]);
      const target = loaded.get(`custom:media_asset:${object.id}`);
      expect(target?.scopeEntityType).toBe("custom:media_asset");
      expect(target?.spaceId).toBe(spaceId);
      expect(target?.tags).toEqual(["allowed-tag"]);
      expect(target?.trustTier).toBe("owner_authored");

      const allSpaces = await kernel.getCachedWorkspaceSpaces(workspaceId);
      expect(
        evaluateLoadedTargetAccess(
          makePrincipal({ tagAllowlist: ["allowed-tag"] }, workspaceId),
          target,
          "read",
          allSpaces,
        ),
      ).toBe(true);
      expect(
        evaluateLoadedTargetAccess(
          makePrincipal({ tagAllowlist: ["denied-tag"] }, workspaceId),
          target,
          "read",
          allSpaces,
        ),
      ).toBe(false);
    } finally {
      harness.close();
    }
  });
});
