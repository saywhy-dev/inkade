import type { Database } from "bun:sqlite";
import {
  ADMIN_USER_SCOPE,
  asApiTokenId,
  asDocumentId,
  asUserId,
  InkadeError,
  resolveTaskScheduleSpan,
  type ContentTrustTier,
  type CreateDocumentInput,
  type CreateOutlineNodeInput,
  type CreateSpaceInput,
  type CreateTaskInput,
  type DocumentId,
  type DocumentRecord,
  type InkadeEvent,
  type OutlineNode,
  type OutlineNodeId,
  type ParsedMarkdownDocument,
  type PatchDocumentSectionInput,
  type ResolveTaskCreateIntentInput,
  type ResolvedTaskCreateIntent,
  type Space,
  type SpaceId,
  type TaskId,
  type TaskRecord,
  type TokenScope,
  type UpdateDocumentInput,
  type UpdateOutlineNodeInput,
  type UpdateSpaceInput,
  type UpdateTaskInput,
  type WorkspaceId,
} from "@inkade/core";
import {
  createInkadeDbKernel,
  createSqliteDatabase,
  seedDefaultWorkspace,
  type InkadeDbKernel,
} from "@inkade/db";
import { defineCommand } from "../application/command-contract.ts";
import { createCommandPipeline, type CommandPipeline } from "../application/command-pipeline.ts";
import {
  createExecutionContext,
  type ExecutionContext,
} from "../application/execution-context.ts";
import {
  assertOutlineInlineTagsForWrite,
  prepareDocumentCreateWrite,
  prepareDocumentUpdateWrite,
  prepareTaskCreateIntent,
  type PreparedDocumentUpdate,
} from "../application/pre-write-guards.ts";
import { spaceEntityChanged } from "../realtime/entity-events.ts";
import { SseHub } from "../realtime/sse-hub.ts";
import { DocumentService } from "../services/document-service.ts";
import { OutlineService } from "../services/outline-service.ts";
import { assertScope, rethrowAsResourceNotFound } from "../services/scope-guard.ts";
import { SpaceService } from "../services/space-service.ts";
import { TaskService } from "../services/task-service.ts";
import type { Principal } from "../types.ts";

/** A parse result no real Markdown parse could ever produce: proves passthrough reuse. */
export const SENTINEL_CREATE: ParsedMarkdownDocument = {
  plainText: "SENTINEL_PLAIN_TEXT_FROM_PREPARE",
  excerpt: "SENTINEL_EXCERPT_FROM_PREPARE",
  inlineTags: ["sentinel-inline"],
  wikilinks: [],
  sections: [],
};

export const SENTINEL_UPDATE: ParsedMarkdownDocument = {
  plainText: "SENTINEL_UPDATED_PLAIN_TEXT",
  excerpt: "SENTINEL_UPDATED_EXCERPT",
  inlineTags: [],
  wikilinks: [],
  sections: [],
};

export const ICS_FIXTURE = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//Inkade//Command Pipeline Test//EN",
  "BEGIN:VEVENT",
  "UID:pipeline-test-event",
  "DTSTAMP:20260210T090000Z",
  "DTSTART:20260211T090000Z",
  "DTEND:20260211T100000Z",
  "SUMMARY:Pipeline sync",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

export interface CreateDocumentCommandInput extends CreateDocumentInput {
  /** Client `Idempotency-Key`; the replay body is reloaded from the kernel ledger. */
  readonly idempotencyKey?: string | undefined;
  readonly requestHash?: string | undefined;
}

/** The pre-write facts a document-create command carries from `prepare` into `commit`. */
export interface PreparedCreateDocument {
  readonly properties: Record<string, unknown> | null | undefined;
  readonly trustTier: ContentTrustTier;
  readonly parsedDocument: ParsedMarkdownDocument;
}

export interface UpdateDocumentCommandInput {
  readonly documentId: DocumentId;
  readonly patch: UpdateDocumentInput;
  readonly expectedVersion?: number | undefined;
}

export interface PatchDocumentSectionCommandInput extends PatchDocumentSectionInput {
  readonly documentId: DocumentId;
}

export interface AppendOutlineNodeCommandInput {
  readonly documentId: DocumentId;
  readonly contentMarkdown: string;
  readonly noteMarkdown?: string | undefined;
  readonly parentNodeId?: OutlineNodeId | null | undefined;
  readonly afterNodeId?: OutlineNodeId | null | undefined;
  readonly checked?: boolean | null | undefined;
  readonly collapsed?: boolean | undefined;
}

export interface UpdateOutlineNodeCommandInput {
  readonly documentId: DocumentId;
  readonly nodeId: OutlineNodeId;
  readonly patch: UpdateOutlineNodeInput;
}

export interface BatchMutateOutlineCommandInput {
  readonly documentId: DocumentId;
  readonly create?: readonly Omit<CreateOutlineNodeInput, "documentId">[] | undefined;
  readonly update?:
    | readonly {
        readonly nodeId: OutlineNodeId;
        readonly patch: UpdateOutlineNodeInput;
      }[]
    | undefined;
  readonly deleteNodeIds?: readonly OutlineNodeId[] | undefined;
}

export interface CreateTaskCommandInput {
  /** Raw quick-syntax text plus its account-local reference date. */
  readonly intent: ResolveTaskCreateIntentInput;
  /** Transport-validated task fields; quick-syntax fields resolved in `prepare` win over these. */
  readonly input: CreateTaskInput;
}

export interface UpdateTaskCommandInput {
  readonly taskId: TaskId;
  readonly patch: UpdateTaskInput;
}

export interface UpdateSpaceCommandInput {
  readonly spaceId: SpaceId;
  readonly patch: UpdateSpaceInput;
}

export interface SpaceRefCommandInput {
  readonly spaceId: SpaceId;
}

interface PreparedUpdateDocument extends PreparedDocumentUpdate {
  readonly current: DocumentRecord;
}

interface OutlineWritePrepared {
  readonly doc: DocumentRecord;
}

interface ActiveOutlineWrite extends OutlineWritePrepared {
  readonly allSpaces: readonly Space[];
}

/** Applies the resolved quick-syntax intent on top of the transport-supplied task defaults. */
function mergeTaskIntent(
  base: CreateTaskInput,
  intent: ResolvedTaskCreateIntent,
): CreateTaskInput {
  const span = resolveTaskScheduleSpan({
    scheduledDate: intent.fields.scheduledDate,
    scheduledEndDate: base.scheduledEndDate,
  });
  return {
    ...base,
    title: intent.title,
    parseQuickSyntax: false,
    priority: intent.fields.priority,
    scheduledDate: span.scheduledDate,
    scheduledEndDate: span.scheduledEndDate,
    scheduledSlot: intent.fields.scheduledSlot,
    scheduledStartMin: intent.fields.scheduledStartMin,
    durationMin: intent.fields.durationMin,
    dueDate: intent.fields.dueDate,
    dueTimeMin: intent.fields.dueTimeMin,
    recurrenceRule: intent.fields.recurrenceRule,
    tags: [...intent.fields.tags, ...(base.tags ?? [])],
  };
}

async function loadActiveOutline(
  kernel: Pick<InkadeDbKernel, "proseTree" | "getCachedWorkspaceSpaces">,
  principal: Principal,
  documentId: DocumentId,
): Promise<ActiveOutlineWrite> {
  const doc = await kernel.proseTree.getDocumentById(principal.workspaceId, documentId);
  if (doc === null || doc.kind !== "outline" || doc.trashedAt !== null) {
    throw new InkadeError("NOT_FOUND", `Outline document "${documentId}" not found`);
  }
  const allSpaces = await kernel.getCachedWorkspaceSpaces(principal.workspaceId);
  return { doc, allSpaces };
}

/**
 * Real service-backed domain commands for the pipeline suite: each command is the same envelope
 * production REST/MCP handlers use (`defineCommand` + the typed domain service), with the lock-free
 * pre-write guards running in `prepare` and the write itself delegated to the service in `commit`.
 * Keeping the commands here — instead of a parallel partial `services/<domain>/commands.ts` — means
 * the pipeline tests exercise the single production implementation.
 */
function createPipelineCommands(deps: {
  readonly kernel: InkadeDbKernel;
  readonly document: DocumentService;
  readonly outline: OutlineService;
  readonly task: TaskService;
  readonly space: SpaceService;
}) {
  const { kernel, document, outline, task, space } = deps;

  return {
    createDocument: defineCommand<
      CreateDocumentCommandInput,
      PreparedCreateDocument,
      DocumentRecord
    >({
      kind: "document.create",
      mutatesSync: true,
      auditTarget: ({ input }) => ({ spaceId: input.spaceId }),
      prepare: async ({ principal, input }) => {
        const guarded = await prepareDocumentCreateWrite(kernel, principal, {
          spaceId: input.spaceId,
          kind: input.kind,
          tags: input.tags,
          contentMarkdown: input.contentMarkdown,
          properties: input.properties,
          sourceUrl: input.sourceUrl,
          sourceMeta: input.sourceMeta,
        });
        return {
          properties: guarded.properties,
          trustTier: guarded.trustTier,
          parsedDocument: guarded.parsedDocument,
        };
      },
      idempotency: ({ principal, input }) => {
        if (input.idempotencyKey === undefined) return null;
        return {
          key: input.idempotencyKey,
          scope: "document.create",
          ...(input.requestHash !== undefined ? { requestHash: input.requestHash } : {}),
          resourceId: (created: DocumentRecord) => created.id,
          serializeResponse: (created: DocumentRecord) => ({
            resourceId: created.id,
            version: created.version,
          }),
          replay: async (record: { readonly resourceId: string | null }) =>
            record.resourceId === null
              ? null
              : kernel.proseTree.getDocumentById(
                  principal.workspaceId,
                  asDocumentId(record.resourceId),
                ),
        };
      },
      commit: ({ principal, input, execCtx }) =>
        document.createDocument(principal, input, execCtx),
    }),

    updateDocument: defineCommand<
      UpdateDocumentCommandInput,
      PreparedUpdateDocument,
      DocumentRecord
    >({
      kind: "document.update",
      mutatesSync: true,
      auditTarget: ({ input }) => ({ documentId: input.documentId }),
      prepare: async ({ principal, input }) => {
        const current = await kernel.proseTree.getDocumentById(
          principal.workspaceId,
          input.documentId,
        );
        if (current === null) {
          throw new InkadeError("NOT_FOUND", `Document "${input.documentId}" not found`);
        }
        if (input.expectedVersion !== undefined && input.expectedVersion !== current.version) {
          throw new InkadeError(
            "CONFLICT",
            `Document "${current.id}" is at version ${current.version}, expected ${input.expectedVersion}`,
          );
        }
        const allSpaces = await kernel.getCachedWorkspaceSpaces(principal.workspaceId);
        const update = await prepareDocumentUpdateWrite(
          kernel,
          principal,
          current,
          {
            ...(input.patch.spaceId !== undefined ? { spaceId: input.patch.spaceId } : {}),
            ...(input.patch.tags !== undefined ? { tags: input.patch.tags } : {}),
            ...(input.patch.contentMarkdown !== undefined
              ? { contentMarkdown: input.patch.contentMarkdown }
              : {}),
            ...(input.patch.properties !== undefined
              ? { properties: input.patch.properties }
              : {}),
            ...(input.patch.sourceUrl !== undefined ? { sourceUrl: input.patch.sourceUrl } : {}),
            ...(input.patch.sourceMeta !== undefined
              ? { sourceMeta: input.patch.sourceMeta }
              : {}),
          },
          allSpaces,
        );
        return { ...update, current };
      },
      commit: ({ principal, input, execCtx }) =>
        document.updateDocument(principal, input.documentId, input.patch, execCtx),
    }),

    patchDocumentSection: defineCommand<
      PatchDocumentSectionCommandInput,
      undefined,
      DocumentRecord
    >({
      kind: "document.patch_section",
      mutatesSync: true,
      auditTarget: ({ input }) => ({ documentId: input.documentId }),
      commit: ({ principal, input, execCtx }) => {
        const { documentId, ...patch } = input;
        return document.patchDocumentSection(principal, documentId, patch, execCtx);
      },
    }),

    trashDocument: defineCommand<DocumentId, undefined, DocumentRecord>({
      kind: "document.trash",
      mutatesSync: true,
      auditTarget: ({ input }) => ({ documentId: input }),
      commit: ({ principal, input, execCtx }) =>
        document.trashDocument(principal, input, execCtx),
    }),

    restoreDocument: defineCommand<DocumentId, undefined, DocumentRecord>({
      kind: "document.restore",
      mutatesSync: true,
      auditTarget: ({ input }) => ({ documentId: input }),
      commit: ({ principal, input, execCtx }) =>
        document.restoreDocument(principal, input, execCtx),
    }),

    appendOutlineNode: defineCommand<AppendOutlineNodeCommandInput, OutlineWritePrepared, OutlineNode>(
      {
        kind: "outline.append",
        mutatesSync: true,
        auditTarget: ({ input }) => ({ documentId: input.documentId }),
        prepare: async ({ principal, input }) => {
          const { doc, allSpaces } = await loadActiveOutline(
            kernel,
            principal,
            input.documentId,
          );
          try {
            assertOutlineInlineTagsForWrite(principal, "append", doc, allSpaces, [
              input.contentMarkdown,
              input.noteMarkdown,
            ]);
          } catch (error) {
            rethrowAsResourceNotFound(error, `Outline document "${input.documentId}" not found`);
          }
          return { doc };
        },
        commit: ({ principal, input, execCtx }) =>
          outline.createNode(
            principal,
            {
              documentId: input.documentId,
              contentMarkdown: input.contentMarkdown,
              parentNodeId: input.parentNodeId ?? null,
              ...(input.afterNodeId !== undefined ? { afterNodeId: input.afterNodeId } : {}),
              ...(input.noteMarkdown !== undefined ? { noteMarkdown: input.noteMarkdown } : {}),
              ...(input.checked !== undefined ? { checked: input.checked } : {}),
              ...(input.collapsed !== undefined ? { collapsed: input.collapsed } : {}),
              authorType: principal.actorType,
            },
            execCtx,
          ),
      },
    ),

    updateOutlineNode: defineCommand<UpdateOutlineNodeCommandInput, OutlineWritePrepared, OutlineNode>(
      {
        kind: "outline.update",
        mutatesSync: true,
        auditTarget: ({ input }) => ({ documentId: input.documentId }),
        prepare: async ({ principal, input }) => {
          const { doc, allSpaces } = await loadActiveOutline(
            kernel,
            principal,
            input.documentId,
          );
          const previous = await kernel.proseTree.getOutlineNodeById(
            input.documentId,
            input.nodeId,
          );
          if (previous === null || previous.deletedAt !== null) {
            throw new InkadeError("NOT_FOUND", `Outline node "${input.nodeId}" not found`);
          }
          try {
            assertOutlineInlineTagsForWrite(principal, "write", doc, allSpaces, [
              input.patch.contentMarkdown ?? previous.contentMarkdown,
              input.patch.noteMarkdown ?? previous.noteMarkdown,
            ]);
          } catch (error) {
            rethrowAsResourceNotFound(error, `Outline document "${input.documentId}" not found`);
          }
          return { doc };
        },
        commit: ({ principal, input, execCtx }) =>
          outline.updateNode(principal, input.nodeId, input.patch, input.documentId, execCtx),
      },
    ),

    batchMutateOutline: defineCommand<
      BatchMutateOutlineCommandInput,
      OutlineWritePrepared,
      Awaited<ReturnType<OutlineService["batchMutate"]>>
    >({
      kind: "outline.batch_mutate",
      mutatesSync: true,
      auditTarget: ({ input }) => ({ documentId: input.documentId }),
      prepare: async ({ principal, input }) => {
        const { doc, allSpaces } = await loadActiveOutline(
          kernel,
          principal,
          input.documentId,
        );
        try {
          for (const create of input.create ?? []) {
            assertOutlineInlineTagsForWrite(principal, "append", doc, allSpaces, [
              create.contentMarkdown,
              create.noteMarkdown,
            ]);
          }
          for (const update of input.update ?? []) {
            assertOutlineInlineTagsForWrite(principal, "write", doc, allSpaces, [
              update.patch.contentMarkdown,
              update.patch.noteMarkdown,
            ]);
          }
        } catch (error) {
          rethrowAsResourceNotFound(error, `Outline document "${input.documentId}" not found`);
        }
        return { doc };
      },
      commit: ({ principal, input, execCtx }) =>
        outline.batchMutate(
          principal,
          {
            documentId: input.documentId,
            operations: [
              ...(input.create ?? []).map((create) => ({
                op: "create" as const,
                contentMarkdown: create.contentMarkdown,
                ...(create.noteMarkdown !== undefined
                  ? { noteMarkdown: create.noteMarkdown }
                  : {}),
                ...(create.checked !== undefined ? { checked: create.checked } : {}),
                ...(create.collapsed !== undefined ? { collapsed: create.collapsed } : {}),
              })),
              ...(input.update ?? []).map((update) => ({
                op: "update" as const,
                nodeId: update.nodeId,
                ...update.patch,
              })),
              ...(input.deleteNodeIds ?? []).map((nodeId) => ({
                op: "delete" as const,
                nodeId,
              })),
            ],
          },
          execCtx,
        ),
    }),

    createTask: defineCommand<CreateTaskCommandInput, CreateTaskInput, TaskRecord>({
      kind: "task.create",
      mutatesSync: true,
      auditTarget: ({ input }) => ({ spaceId: input.input.spaceId }),
      // Lock-free: quick syntax (`!high`, `@tomorrow`, `#tag`, …) resolves before the write lock.
      prepare: async ({ input }) => mergeTaskIntent(input.input, await prepareTaskCreateIntent(input.intent)),
      commit: ({ principal, prepared, execCtx }) =>
        task.createTask(principal, prepared, execCtx),
    }),

    updateTask: defineCommand<UpdateTaskCommandInput, undefined, TaskRecord>({
      kind: "task.update",
      mutatesSync: true,
      commit: ({ principal, input, execCtx }) =>
        task.updateTask(principal, input.taskId, input.patch, execCtx),
    }),

    rescheduleTask: defineCommand<
      Parameters<TaskService["rescheduleTask"]>[1],
      undefined,
      TaskRecord
    >({
      kind: "task.reschedule",
      mutatesSync: true,
      commit: ({ principal, input, execCtx }) => task.rescheduleTask(principal, input, execCtx),
    }),

    createSpace: defineCommand<CreateSpaceInput, undefined, Space>({
      kind: "space.create",
      mutatesSync: true,
      auditTarget: ({ input }) => ({ spaceId: input.parentId ?? null }),
      commit: ({ principal, input, execCtx }) => space.createSpace(principal, input, execCtx),
    }),

    updateSpace: defineCommand<UpdateSpaceCommandInput, undefined, Space>({
      kind: "space.update",
      mutatesSync: true,
      auditTarget: ({ input }) => ({ spaceId: input.spaceId }),
      commit: ({ principal, input, execCtx }) =>
        space.updateSpace(principal, input.spaceId, input.patch, execCtx),
    }),

    archiveSpace: defineCommand<SpaceRefCommandInput, undefined, Space>({
      kind: "space.archive",
      mutatesSync: true,
      auditTarget: ({ input }) => ({ spaceId: input.spaceId }),
      commit: ({ principal, input, execCtx }) =>
        space.archiveSpace(principal, input.spaceId, execCtx),
    }),

    /**
     * Hard delete has no `SpaceService` method (the store owns the emptiness check), so this one
     * command stays kernel-direct: archived-only, `hard_delete` scope, and the same post-commit
     * entity frame the service would publish.
     */
    deleteSpace: defineCommand<SpaceRefCommandInput, undefined, boolean>({
      kind: "space.delete",
      mutatesSync: true,
      auditTarget: ({ input }) => ({ spaceId: input.spaceId }),
      prepare: async ({ principal, input }) => {
        const allSpaces = await kernel.getCachedWorkspaceSpaces(principal.workspaceId);
        const target = allSpaces.find((candidate) => candidate.id === input.spaceId);
        if (target === undefined) {
          throw new InkadeError("NOT_FOUND", `Space "${input.spaceId}" not found`);
        }
        try {
          assertScope(
            principal.scope,
            "hard_delete",
            { entityType: "space", spaceId: input.spaceId },
            allSpaces,
          );
        } catch (error) {
          rethrowAsResourceNotFound(error, `Space "${input.spaceId}" not found`);
        }
        if (target.archivedAt === null) {
          throw new InkadeError(
            "CONFLICT",
            `Space "${input.spaceId}" must be archived before it can be deleted`,
          );
        }
        return undefined;
      },
      commit: async ({ principal, input, execCtx }) => {
        const deleted = await kernel.workspaceAuth.deleteSpaceIfEmpty(
          principal.workspaceId,
          input.spaceId,
        );
        if (!deleted) {
          throw new InkadeError("CONFLICT", `Space "${input.spaceId}" is not empty`);
        }
        execCtx.postCommit?.enqueueEntityEvent(
          spaceEntityChanged(
            { workspaceId: principal.workspaceId, actorType: principal.actorType },
            input.spaceId,
            { entity: "space", action: "deleted", entityId: input.spaceId },
          ),
        );
        return deleted;
      },
    }),
  };
}

export interface PipelineFixture {
  readonly sqlite: Database;
  readonly kernel: InkadeDbKernel;
  readonly sseHub: SseHub;
  readonly pipeline: CommandPipeline;
  readonly workspaceId: WorkspaceId;
  readonly principal: Principal;
  readonly published: InkadeEvent[];
  readonly indexed: DocumentId[];
  /** Real-service-backed commands sharing this fixture's kernel, SSE hub and reindex sink. */
  readonly commands: ReturnType<typeof createPipelineCommands>;
  close(): void;
}

/** Real SQLite (`:memory:`) + concrete kernel + real `SseHub`: no mocks on the write path. */
async function createPipelineFixture(): Promise<PipelineFixture> {
  const { sqlite, db } = createSqliteDatabase(":memory:");
  const kernel = createInkadeDbKernel(sqlite, db);
  const seeded = await seedDefaultWorkspace(kernel, {
    dailyDate: "2026-02-10",
    mode: "structure_only",
  });
  const sseHub = new SseHub({ spaces: kernel });
  const published: InkadeEvent[] = [];
  const indexed: DocumentId[] = [];
  sseHub.onPublish((event) => {
    published.push(event);
  });
  const onDocumentChanged = (_workspaceId: WorkspaceId, documentId: DocumentId): void => {
    indexed.push(documentId);
  };
  const pipeline = createCommandPipeline({
    kernel,
    sseHub,
    onDocumentChanged,
  });
  const document = new DocumentService(kernel, sseHub, onDocumentChanged);
  const outline = new OutlineService(kernel, sseHub, { onDocumentChanged });
  const task = new TaskService({ kernel, sseHub });
  const space = new SpaceService(kernel, sseHub);
  const userId = asUserId("usr_command_pipeline_owner");
  const workspaceId = seeded.workspace.id;
  const principal: Principal = {
    kind: "user",
    userId,
    workspaceId,
    workspaceRole: "owner",
    scope: ADMIN_USER_SCOPE,
    actorType: "human",
    actorId: userId,
  };
  return {
    sqlite,
    kernel,
    sseHub,
    pipeline,
    workspaceId,
    principal,
    published,
    indexed,
    commands: createPipelineCommands({ kernel, document, outline, task, space }),
    close: () => {
      sqlite.close();
    },
  };
}

export interface FixtureRegistry {
  next(): Promise<PipelineFixture>;
  closeAll(): void;
}

/** Tracks every fixture a test file creates so `afterEach` can always release handles. */
export function fixtureRegistry(): FixtureRegistry {
  const open: PipelineFixture[] = [];
  return {
    async next() {
      const created = await createPipelineFixture();
      open.push(created);
      return created;
    },
    closeAll() {
      for (const item of open.splice(0)) item.close();
    },
  };
}

export function tokenPrincipal(workspaceId: WorkspaceId, scope: TokenScope, suffix: string): Principal {
  const tokenId = asApiTokenId(`tok_command_pipeline_${suffix}`);
  return {
    kind: "token",
    tokenId,
    tokenName: `command-pipeline-${suffix}`,
    workspaceId,
    scope,
    actorType: "agent",
    actorId: tokenId,
  };
}

export function restCtx(): ExecutionContext {
  return createExecutionContext({ transport: "rest", commandTransport: "rest" });
}

export function importCtx(): ExecutionContext {
  return createExecutionContext({ transport: "system", commandTransport: "import" });
}

export function schedulerCtx(): ExecutionContext {
  return createExecutionContext({ transport: "system", commandTransport: "scheduler" });
}

export function documentInput(
  spaceId: SpaceId,
  overrides: Partial<CreateDocumentCommandInput> = {},
): CreateDocumentCommandInput {
  return {
    spaceId,
    kind: "article",
    title: "Pipeline document",
    contentMarkdown: "# Heading\n\nBody text.",
    ...overrides,
  };
}

export function countDocuments(kernel: InkadeDbKernel, workspaceId: WorkspaceId): number {
  const row = kernel.sqlite
    .query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM documents WHERE workspace_id = ?")
    .get(workspaceId);
  return Number(row?.n ?? 0);
}

export function countOutlineNodes(kernel: InkadeDbKernel): number {
  const row = kernel.sqlite.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM outline_nodes").get();
  return Number(row?.n ?? 0);
}

export function pokeReasons(published: readonly InkadeEvent[]): string[] {
  return published
    .filter((event) => event.type === "sync.poke")
    .map((event) => (event.type === "sync.poke" ? (event.payload.reason ?? "") : ""));
}

export function entityChangedEvents(published: readonly InkadeEvent[]): InkadeEvent[] {
  return published.filter((event) => event.type === "entity.changed");
}

export function sleep(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

export function yieldToEventLoop(): Promise<void> {
  return new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
}

/** Awaits a command that must reject and returns the thrown error for assertions. */
export async function rejectionOf(run: Promise<unknown>): Promise<Error> {
  try {
    await run;
  } catch (error) {
    // intentional-fallback: the rejection is the assertion subject, not a swallowed fault.
    return error instanceof Error ? error : new Error(String(error));
  }
  throw new Error("expected the command to reject, but it resolved");
}
