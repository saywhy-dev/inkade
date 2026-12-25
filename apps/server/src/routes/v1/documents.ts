import type { Hono } from "hono";
import {
  asDocumentId,
  DOCUMENT_KINDS,
  type BatchTriageDocumentsInput,
  type BatchTriageDocumentsResponse,
  type DocumentRecord,
  type PropertySchemaValidationResult,
} from "@inkade/core";
import {
  ATTEST_DOCUMENT_ENDPOINT,
  BATCH_TRIAGE_DOCUMENTS_ENDPOINT,
  CREATE_DOCUMENT_ENDPOINT,
  DELETE_DOCUMENT_ENDPOINT,
  ENSURE_DAILY_DOCUMENT_ENDPOINT,
  GET_DAILY_DOCUMENT_ENDPOINT,
  GET_DOCUMENT_ENDPOINT,
  GET_DOCUMENT_GRAPH_ENDPOINT,
  GET_DOCUMENT_REVISION_DIFF_ENDPOINT,
  GET_RELATED_DOCUMENTS_ENDPOINT,
  HANDOFF_DOCUMENT_ENDPOINT,
  LINK_DOCUMENT_TARGET_ENDPOINT,
  LIST_DOCUMENT_BACKLINKS_ENDPOINT,
  LIST_DOCUMENT_NODES_ENDPOINT,
  LIST_DOCUMENT_REVISIONS_ENDPOINT,
  LIST_DOCUMENT_UNLINKED_MENTIONS_ENDPOINT,
  LIST_DOCUMENTS_ENDPOINT,
  PATCH_DOCUMENT_SECTION_ENDPOINT,
  READ_AGENT_UPDATE_DOCUMENT_ENDPOINT,
  RESTORE_DOCUMENT_ENDPOINT,
  RESTORE_DOCUMENT_REVISION_ENDPOINT,
  SCAFFOLD_DOCUMENT_ENDPOINT,
  TRASH_DOCUMENT_ENDPOINT,
  UPDATE_DOCUMENT_ENDPOINT,
  type DailyOutlineResponse,
} from "@inkade/core/contracts";
import {
  attestDocumentBodySchema,
  batchTriageDocumentsInputSchema,
  createDocumentInputSchema,
  dailyDateParamSchema,
  deleteDocumentQuerySchema,
  documentGraphQuerySchema,
  documentIdParamSchema,
  documentRevisionRestoreParamSchema,
  handoffDocumentBodySchema,
  linkDocumentTargetInputSchema,
  listDocumentsQuerySchema,
  listRevisionsQuerySchema,
  patchDocumentSectionInputSchema,
  relatedDocumentsQuerySchema,
  restoreRevisionBodySchema,
  revisionDiffQuerySchema,
  scaffoldDocumentInputSchema,
  updateDocumentInputSchema,
} from "@inkade/core/validators";
import { defineCommand } from "../../application/command-contract.ts";
import { buildUntrustedDataNotice, deriveDocumentTrustTier } from "../../lib/trust.ts";
import { computeRequestHash, readIdempotencyKey } from "../../services/idempotency-service.ts";
import type {
  PreparedBatchTriageDocuments,
  PreparedDocumentUpdate,
  PreparedPatchSection,
  PreparedRestoreRevision,
  VerifiedParsedDocument,
} from "../../services/document-service.ts";
import type { InkadeServices } from "../../services/index.ts";
import { authorizeDocumentCreatePreflight } from "../../services/document/write-validation.ts";
import { getAllWorkspaceSpaces, rethrowAsResourceNotFound } from "../../services/scope-guard.ts";
import type { Principal, InkadeAppEnv } from "../../types.ts";
import {
  contractJson,
  parseContractOptionalJson,
  v1Subpath,
  validateContractJson,
  validateContractParam,
  validateContractQuery,
} from "../contract-route.ts";
import { DOCUMENT_JSON_BODY_MAX_BYTES } from "../http-body-limit.ts";
import { registerDocumentTransferRoutes } from "./document-transfer.ts";
import { replayOrNull, restWriteCommand } from "./write-command.ts";

type DocumentCreateResponse = {
  readonly document: DocumentRecord;
  readonly schemaValidation?: PropertySchemaValidationResult | undefined;
};

/** Pipeline output: the wire body plus the replay flag the HTTP status code depends on. */
type DocumentCreateOutcome = DocumentCreateResponse & { readonly replayed: boolean };

interface DocumentCreateRestInput {
  readonly input: Parameters<InkadeServices["document"]["createDocument"]>[1];
  readonly idempotencyKey?: string | null | undefined;
  readonly requestHash?: string | undefined;
}

/**
 * Parses document Markdown in the lock-free `prepare` phase. Large payloads run inside the
 * bounded `ComputeJobRunner` so the HTTP event loop (and `/health`) stays responsive.
 */
async function prepareDocumentBody(
  services: InkadeServices,
  contentMarkdown: string | undefined,
): Promise<VerifiedParsedDocument | undefined> {
  if (contentMarkdown === undefined) return undefined;
  const parsed = await services.computeJobRunner.parseDocument(contentMarkdown, { priority: "interactive" });
  return { markdown: contentMarkdown, parsed };
}

async function summarizeDocumentWrite(
  services: InkadeServices,
  principal: Principal,
  document: DocumentRecord,
): Promise<DocumentCreateResponse> {
  const schemaValidation = await services.document.getSchemaValidationHints(
    principal,
    document.spaceId,
    document.properties,
  );
  return schemaValidation ? { document, schemaValidation } : { document };
}

/**
 * Every mutating document route as one domain command. The bodies delegate to the typed
 * document/outline services, which stay the single source of scope checks, audit capture,
 * entity events and wakes; the pipeline adds the transaction, the audited decision and the
 * coalesced `sync.poke`.
 */
function createDocumentRouteCommands(services: InkadeServices) {
  const { document, outline } = services;

  return {
    create: defineCommand<
      DocumentCreateRestInput,
      VerifiedParsedDocument | undefined,
      DocumentCreateOutcome
    >({
      kind: "document.create",
      auditAction: "create_document",
      mutatesSync: true,
      auditTarget: ({ input }) => ({ spaceId: input.input.spaceId }),
      prepare: async ({ kernel, principal, input }) => {
        const contentMarkdown = input.input.contentMarkdown;
        if (contentMarkdown === undefined) return undefined;
        const allSpaces = await getAllWorkspaceSpaces(kernel, principal.workspaceId);
        await authorizeDocumentCreatePreflight(
          kernel,
          principal,
          {
            spaceId: input.input.spaceId,
            kind: input.input.kind,
            title: input.input.title,
            tags: input.input.tags,
            properties: input.input.properties,
            sourceUrl: input.input.sourceUrl,
            sourceMeta: input.input.sourceMeta,
            actorType: principal.actorType,
            allSpaces,
          },
          { deferInlineOnlyTags: contentMarkdown.length > 0 },
        );
        return prepareDocumentBody(services, contentMarkdown);
      },
      idempotency: ({ principal, input }) => {
        if (input.idempotencyKey === undefined || input.idempotencyKey === null) return undefined;
        return {
          key: input.idempotencyKey,
          scope: "create_document",
          ...(input.requestHash !== undefined ? { requestHash: input.requestHash } : {}),
          resourceId: (outcome: DocumentCreateOutcome) => outcome.document.id,
          serializeResponse: (outcome: DocumentCreateOutcome) => ({
            resourceId: outcome.document.id,
            version: outcome.document.version,
          }),
          replay: async (record: { readonly resourceId: string | null }) => {
            const resourceId = record.resourceId;
            if (resourceId === null) return null;
            const documentRecord = await replayOrNull(() =>
              document.getDocument(principal, asDocumentId(resourceId)),
            );
            if (documentRecord === null) return null;
            return {
              ...(await summarizeDocumentWrite(services, principal, documentRecord)),
              replayed: true,
            };
          },
        };
      },
      commit: async ({ principal, input, prepared, execCtx }) => {
        const created = await document.createDocument(
          principal,
          input.input,
          execCtx,
          prepared?.parsed,
        );
        return { ...(await summarizeDocumentWrite(services, principal, created)), replayed: false };
      },
    }),

    scaffold: restWriteCommand<
      Parameters<InkadeServices["document"]["scaffoldDocument"]>[1],
      DocumentCreateResponse
    >({
      kind: "document.scaffold",
      auditAction: "scaffold_document",
      mutatesSync: true,
      auditTarget: (input) => ({ spaceId: input.spaceId }),
      write: async (principal, input, execCtx) =>
        summarizeDocumentWrite(
          services,
          principal,
          await document.scaffoldDocument(principal, input, execCtx),
        ),
    }),

    ensureDaily: restWriteCommand<{ readonly date: string }, DailyOutlineResponse>({
      kind: "outline.ensure_daily",
      auditAction: "ensure_daily_outline",
      mutatesSync: true,
      write: (principal, input, execCtx) =>
        outline.getOrCreateDailyOutline(principal, input.date, execCtx),
    }),

    patchSection: defineCommand<
      { readonly documentId: DocumentRecord["id"] } & Parameters<
        InkadeServices["document"]["patchDocumentSection"]
      >[2],
      PreparedPatchSection | undefined,
      DocumentRecord
    >({
      kind: "document.patch_section",
      auditAction: "patch_document_section",
      mutatesSync: true,
      auditTarget: ({ input }) => ({ documentId: input.documentId }),
      prepare: ({ principal, input }) => {
        const { documentId, ...patch } = input;
        return document.preparePatchDocumentSection(principal, documentId, patch);
      },
      commit: ({ principal, input, prepared, execCtx }) => {
        const { documentId, ...patch } = input;
        return document.patchDocumentSection(principal, documentId, patch, execCtx, prepared);
      },
    }),

    update: defineCommand<
      { readonly documentId: DocumentRecord["id"] } & Parameters<
        InkadeServices["document"]["updateDocument"]
      >[2],
      PreparedDocumentUpdate,
      DocumentCreateResponse
    >({
      kind: "document.update",
      auditAction: "update_document",
      mutatesSync: true,
      auditTarget: ({ input }) => ({ documentId: input.documentId }),
      prepare: async ({ principal, input }) => {
        const { documentId, ...patch } = input;
        if (patch.contentMarkdown !== undefined) {
          const { contentMarkdown: _deferredMarkdown, ...headerPatch } = patch;
          await document.prepareUpdateDocument(principal, documentId, headerPatch);
          const preparedMarkdown = await prepareDocumentBody(services, patch.contentMarkdown);
          return document.prepareUpdateDocument(principal, documentId, patch, preparedMarkdown);
        }
        return document.prepareUpdateDocument(principal, documentId, patch);
      },
      commit: async ({ principal, input, prepared, execCtx }) => {
        const { documentId, ...patch } = input;
        const updated = await document.updateDocument(
          principal,
          documentId,
          patch,
          execCtx,
          undefined,
          prepared,
        );
        return summarizeDocumentWrite(services, principal, updated);
      },
    }),

    batchTriage: defineCommand<
      BatchTriageDocumentsInput,
      PreparedBatchTriageDocuments,
      BatchTriageDocumentsResponse
    >({
      kind: "document.batch_triage",
      auditAction: "batch_triage_documents",
      mutatesSync: true,
      auditTarget: ({ input }) => ({
        ...(input.spaceId !== undefined ? { spaceId: input.spaceId } : {}),
        ...(input.documentIds.length === 1 ? { documentId: input.documentIds[0] } : {}),
      }),
      prepare: ({ principal, input }) =>
        document.prepareBatchTriageDocuments(principal, input),
      commit: ({ principal, prepared, execCtx }) =>
        document.commitBatchTriageDocuments(principal, prepared, execCtx),
    }),

    trash: restWriteCommand<{ readonly documentId: DocumentRecord["id"] }, DocumentCreateResponse>({
      kind: "document.trash",
      auditAction: "trash_document",
      mutatesSync: true,
      auditTarget: (input) => ({ documentId: input.documentId }),
      write: async (principal, input, execCtx) => ({
        document: await document.trashDocument(principal, input.documentId, execCtx),
      }),
    }),

    hardDelete: restWriteCommand<
      { readonly documentId: DocumentRecord["id"]; readonly expectedTrashGeneration: string },
      { readonly deleted: true; readonly id: DocumentRecord["id"] }
    >({
      kind: "document.hard_delete",
      auditAction: "hard_delete_document",
      mutatesSync: true,
      auditTarget: (input) => ({ documentId: input.documentId }),
      write: async (principal, input, execCtx) => {
        await document.hardDeleteDocument(
          principal,
          input.documentId,
          input.expectedTrashGeneration,
          execCtx,
        );
        return { deleted: true, id: input.documentId };
      },
    }),

    restoreRevision: defineCommand<
      {
        readonly documentId: DocumentRecord["id"];
        readonly version: number;
        readonly expectedVersion?: number | undefined;
      },
      PreparedRestoreRevision | undefined,
      { readonly document: DocumentRecord }
    >({
      kind: "document.restore_revision",
      auditAction: "restore_document_revision",
      mutatesSync: true,
      auditTarget: ({ input }) => ({ documentId: input.documentId }),
      prepare: ({ principal, input }) =>
        document.prepareRestoreRevision(principal, input.documentId, input.version),
      commit: async ({ principal, input, prepared, execCtx }) => ({
        document: await document.restoreRevision(
          principal,
          input.documentId,
          input.version,
          { expectedVersion: input.expectedVersion, ctx: execCtx, prepared },
        ),
      }),
    }),

    restore: restWriteCommand<{ readonly documentId: DocumentRecord["id"] }, { readonly document: DocumentRecord }>({
      kind: "document.restore",
      auditAction: "restore_document",
      mutatesSync: true,
      auditTarget: (input) => ({ documentId: input.documentId }),
      write: async (principal, input, execCtx) => ({
        document: await document.restoreDocument(principal, input.documentId, execCtx),
      }),
    }),

    attest: restWriteCommand<
      {
        readonly documentId: DocumentRecord["id"];
        readonly expectedVersion?: number | undefined;
        readonly expectedContentHash?: string | undefined;
      },
      { readonly document: DocumentRecord }
    >({
      kind: "document.attest",
      auditAction: "attest_document",
      mutatesSync: true,
      auditTarget: (input) => ({ documentId: input.documentId }),
      write: async (principal, input, execCtx) => {
        try {
          const attested = await document.attestOwnerDocument(
            principal,
            input.documentId,
            input.expectedVersion !== undefined || input.expectedContentHash !== undefined
              ? {
                  expectedVersion: input.expectedVersion,
                  expectedContentHash: input.expectedContentHash,
                }
              : undefined,
            execCtx,
          );
          return { document: attested };
        } catch (err) {
          rethrowAsResourceNotFound(err, `Document "${input.documentId}" not found`);
        }
      },
    }),

    readAgentUpdate: restWriteCommand<
      { readonly documentId: DocumentRecord["id"] },
      { readonly document: DocumentRecord }
    >({
      kind: "document.read_agent_update",
      auditAction: "read_agent_update",
      mutatesSync: true,
      auditTarget: (input) => ({ documentId: input.documentId }),
      write: async (principal, input, execCtx) => ({
        document: await document.markAgentUpdateRead(principal, input.documentId, execCtx),
      }),
    }),

    linkTarget: restWriteCommand<
      { readonly documentId: DocumentRecord["id"]; readonly targetDocumentId: DocumentRecord["id"] },
      Awaited<ReturnType<InkadeServices["document"]["linkDocumentTarget"]>>
    >({
      kind: "document.link_target",
      auditAction: "link_document_target",
      mutatesSync: true,
      auditTarget: (input) => ({ documentId: input.documentId }),
      write: (principal, input, execCtx) =>
        document.linkDocumentTarget(principal, input.documentId, input.targetDocumentId, execCtx),
    }),

    handoff: restWriteCommand<
      { readonly documentId: DocumentRecord["id"] } & Parameters<
        InkadeServices["document"]["handoffDocument"]
      >[2],
      Awaited<ReturnType<InkadeServices["document"]["handoffDocument"]>>
    >({
      kind: "document.handoff",
      auditAction: "handoff_document",
      mutatesSync: true,
      auditTarget: (input) => ({
        documentId: input.documentId,
        ...(input.targetSpaceId !== undefined ? { spaceId: input.targetSpaceId } : {}),
      }),
      write: (principal, input, execCtx) => {
        const { documentId, ...handoff } = input;
        return document.handoffDocument(principal, documentId, handoff, execCtx);
      },
    }),
  };
}

type DocumentRouteCommands = ReturnType<typeof createDocumentRouteCommands>;

function registerDocumentReadRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  router.get(
    v1Subpath(LIST_DOCUMENTS_ENDPOINT),
    validateContractQuery(LIST_DOCUMENTS_ENDPOINT, listDocumentsQuerySchema),
    async (c) => {
      const result = await services.document.listDocumentsPage(
        c.get("principal"),
        c.req.valid("query"),
      );
      return contractJson(c, LIST_DOCUMENTS_ENDPOINT, result);
    },
  );

  router.get(
    v1Subpath(GET_DAILY_DOCUMENT_ENDPOINT),
    validateContractParam(GET_DAILY_DOCUMENT_ENDPOINT, dailyDateParamSchema),
    async (c) => {
      const result = await services.outline.getDailyOutline(
        c.get("principal"),
        c.req.valid("param").date,
      );
      return contractJson(c, GET_DAILY_DOCUMENT_ENDPOINT, result);
    },
  );

  router.get(
    v1Subpath(GET_DOCUMENT_ENDPOINT),
    validateContractParam(GET_DOCUMENT_ENDPOINT, documentIdParamSchema),
    async (c) => {
      const principal = c.get("principal");
      const document = await services.document.getDocument(principal, c.req.valid("param").id);
      const nodes =
        document.kind === DOCUMENT_KINDS.byKey.Outline
          ? await services.outline.listNodes(principal, document.id)
          : undefined;
      const trustTier = deriveDocumentTrustTier(document);
      const untrustedDataNotice = buildUntrustedDataNotice(trustTier, document.sourceMeta);
      return contractJson(c, GET_DOCUMENT_ENDPOINT, {
        ...(nodes ? { document, nodes } : { document }),
        trustTier,
        ...(untrustedDataNotice ? { untrustedDataNotice } : {}),
      });
    },
  );

  router.get(
    v1Subpath(LIST_DOCUMENT_REVISIONS_ENDPOINT),
    validateContractParam(LIST_DOCUMENT_REVISIONS_ENDPOINT, documentIdParamSchema),
    validateContractQuery(LIST_DOCUMENT_REVISIONS_ENDPOINT, listRevisionsQuerySchema),
    async (c) => {
      const result = await services.document.listRevisionsPage(
        c.get("principal"),
        c.req.valid("param").id,
        c.req.valid("query"),
      );
      return contractJson(c, LIST_DOCUMENT_REVISIONS_ENDPOINT, result);
    },
  );

  router.get(
    v1Subpath(GET_DOCUMENT_REVISION_DIFF_ENDPOINT),
    validateContractParam(GET_DOCUMENT_REVISION_DIFF_ENDPOINT, documentIdParamSchema),
    validateContractQuery(GET_DOCUMENT_REVISION_DIFF_ENDPOINT, revisionDiffQuerySchema),
    async (c) => {
      const { from, to } = c.req.valid("query");
      const diff = await services.document.getRevisionDiff(
        c.get("principal"),
        c.req.valid("param").id,
        from,
        to,
      );
      return contractJson(c, GET_DOCUMENT_REVISION_DIFF_ENDPOINT, diff);
    },
  );
}

function registerDocumentCrudRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
  commands: DocumentRouteCommands,
): void {
  const { commandPipeline } = services;

  router.post(
    v1Subpath(CREATE_DOCUMENT_ENDPOINT),
    validateContractJson(CREATE_DOCUMENT_ENDPOINT, createDocumentInputSchema, {
      maxBytes: DOCUMENT_JSON_BODY_MAX_BYTES,
    }),
    async (c) => {
      const idempotencyKey = readIdempotencyKey(c.req.raw.headers);
      const input = c.req.valid("json");
      const outcome = await commandPipeline.run(
        commands.create,
        c.get("principal"),
        {
          input,
          ...(idempotencyKey !== null
            ? { idempotencyKey, requestHash: computeRequestHash(input) }
            : {}),
        },
        c.get("execCtx"),
      );
      const { replayed, ...body } = outcome;
      return contractJson(c, CREATE_DOCUMENT_ENDPOINT, body, replayed ? 200 : 201);
    },
  );

  router.post(
    v1Subpath(SCAFFOLD_DOCUMENT_ENDPOINT),
    validateContractJson(SCAFFOLD_DOCUMENT_ENDPOINT, scaffoldDocumentInputSchema, {
      maxBytes: DOCUMENT_JSON_BODY_MAX_BYTES,
    }),
    async (c) => {
      const result = await commandPipeline.run(
        commands.scaffold,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return contractJson(c, SCAFFOLD_DOCUMENT_ENDPOINT, result, 201);
    },
  );

  router.post(
    v1Subpath(BATCH_TRIAGE_DOCUMENTS_ENDPOINT),
    validateContractJson(BATCH_TRIAGE_DOCUMENTS_ENDPOINT, batchTriageDocumentsInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.batchTriage,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return contractJson(c, BATCH_TRIAGE_DOCUMENTS_ENDPOINT, result);
    },
  );

  router.post(
    v1Subpath(HANDOFF_DOCUMENT_ENDPOINT),
    validateContractParam(HANDOFF_DOCUMENT_ENDPOINT, documentIdParamSchema),
    validateContractJson(HANDOFF_DOCUMENT_ENDPOINT, handoffDocumentBodySchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.handoff,
        c.get("principal"),
        {
          documentId: c.req.valid("param").id,
          ...c.req.valid("json"),
        },
        c.get("execCtx"),
      );
      return contractJson(c, HANDOFF_DOCUMENT_ENDPOINT, result);
    },
  );

  router.post(
    v1Subpath(ENSURE_DAILY_DOCUMENT_ENDPOINT),
    validateContractParam(ENSURE_DAILY_DOCUMENT_ENDPOINT, dailyDateParamSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.ensureDaily,
        c.get("principal"),
        { date: c.req.valid("param").date },
        c.get("execCtx"),
      );
      return contractJson(
        c,
        ENSURE_DAILY_DOCUMENT_ENDPOINT,
        result,
        result.created === true ? 201 : 200,
      );
    },
  );

  router.patch(
    v1Subpath(UPDATE_DOCUMENT_ENDPOINT),
    validateContractParam(UPDATE_DOCUMENT_ENDPOINT, documentIdParamSchema),
    validateContractJson(UPDATE_DOCUMENT_ENDPOINT, updateDocumentInputSchema, {
      maxBytes: DOCUMENT_JSON_BODY_MAX_BYTES,
    }),
    async (c) => {
      const result = await commandPipeline.run(
        commands.update,
        c.get("principal"),
        {
          documentId: c.req.valid("param").id,
          ...c.req.valid("json"),
        },
        c.get("execCtx"),
      );
      return contractJson(c, UPDATE_DOCUMENT_ENDPOINT, result);
    },
  );

  router.delete(
    v1Subpath(DELETE_DOCUMENT_ENDPOINT),
    validateContractParam(DELETE_DOCUMENT_ENDPOINT, documentIdParamSchema),
    validateContractQuery(DELETE_DOCUMENT_ENDPOINT, deleteDocumentQuerySchema),
    async (c) => {
      const query = c.req.valid("query");
      const { id } = c.req.valid("param");
      const principal = c.get("principal");
      const execCtx = c.get("execCtx");
      if (query.hard === true) {
        const result = await commandPipeline.run(
          commands.hardDelete,
          principal,
          { documentId: id, expectedTrashGeneration: query.expectedTrashGeneration },
          execCtx,
        );
        return contractJson(c, DELETE_DOCUMENT_ENDPOINT, result);
      }
      const result = await commandPipeline.run(
        commands.trash,
        principal,
        { documentId: id },
        execCtx,
      );
      return contractJson(c, DELETE_DOCUMENT_ENDPOINT, result);
    },
  );

  router.post(
    v1Subpath(PATCH_DOCUMENT_SECTION_ENDPOINT),
    validateContractParam(PATCH_DOCUMENT_SECTION_ENDPOINT, documentIdParamSchema),
    validateContractJson(PATCH_DOCUMENT_SECTION_ENDPOINT, patchDocumentSectionInputSchema, {
      maxBytes: DOCUMENT_JSON_BODY_MAX_BYTES,
    }),
    async (c) => {
      const document = await commandPipeline.run(
        commands.patchSection,
        c.get("principal"),
        {
          documentId: c.req.valid("param").id,
          ...c.req.valid("json"),
        },
        c.get("execCtx"),
      );
      return contractJson(c, PATCH_DOCUMENT_SECTION_ENDPOINT, { document });
    },
  );
}

function registerDocumentRevisionRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
  commands: DocumentRouteCommands,
): void {
  const { commandPipeline } = services;

  router.post(
    v1Subpath(RESTORE_DOCUMENT_REVISION_ENDPOINT),
    validateContractParam(RESTORE_DOCUMENT_REVISION_ENDPOINT, documentRevisionRestoreParamSchema),
    async (c) => {
      const { id, version } = c.req.valid("param");
      const parsedBody = await parseContractOptionalJson(
        c,
        RESTORE_DOCUMENT_REVISION_ENDPOINT,
        restoreRevisionBodySchema,
        { message: "Invalid restore revision payload" },
      );
      const result = await commandPipeline.run(
        commands.restoreRevision,
        c.get("principal"),
        {
          documentId: id,
          version,
          ...(parsedBody.expectedVersion !== undefined
            ? { expectedVersion: parsedBody.expectedVersion }
            : {}),
        },
        c.get("execCtx"),
      );
      return contractJson(c, RESTORE_DOCUMENT_REVISION_ENDPOINT, result);
    },
  );

  router.post(
    v1Subpath(TRASH_DOCUMENT_ENDPOINT),
    validateContractParam(TRASH_DOCUMENT_ENDPOINT, documentIdParamSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.trash,
        c.get("principal"),
        { documentId: c.req.valid("param").id },
        c.get("execCtx"),
      );
      return contractJson(c, TRASH_DOCUMENT_ENDPOINT, result);
    },
  );

  router.post(
    v1Subpath(RESTORE_DOCUMENT_ENDPOINT),
    validateContractParam(RESTORE_DOCUMENT_ENDPOINT, documentIdParamSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.restore,
        c.get("principal"),
        { documentId: c.req.valid("param").id },
        c.get("execCtx"),
      );
      return contractJson(c, RESTORE_DOCUMENT_ENDPOINT, result);
    },
  );

  router.post(
    v1Subpath(ATTEST_DOCUMENT_ENDPOINT),
    validateContractParam(ATTEST_DOCUMENT_ENDPOINT, documentIdParamSchema),
    validateContractJson(ATTEST_DOCUMENT_ENDPOINT, attestDocumentBodySchema),
    async (c) => {
      const body = c.req.valid("json");
      const result = await commandPipeline.run(
        commands.attest,
        c.get("principal"),
        {
          documentId: c.req.valid("param").id,
          ...(body.expectedVersion !== undefined
            ? { expectedVersion: body.expectedVersion }
            : {}),
          ...(body.expectedContentHash !== undefined
            ? { expectedContentHash: body.expectedContentHash }
            : {}),
        },
        c.get("execCtx"),
      );
      return contractJson(c, ATTEST_DOCUMENT_ENDPOINT, result);
    },
  );

  router.post(
    v1Subpath(READ_AGENT_UPDATE_DOCUMENT_ENDPOINT),
    validateContractParam(READ_AGENT_UPDATE_DOCUMENT_ENDPOINT, documentIdParamSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.readAgentUpdate,
        c.get("principal"),
        { documentId: c.req.valid("param").id },
        c.get("execCtx"),
      );
      return contractJson(c, READ_AGENT_UPDATE_DOCUMENT_ENDPOINT, result);
    },
  );
}

function registerDocumentGraphRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
  commands: DocumentRouteCommands,
): void {
  const { commandPipeline } = services;

  // Registered before outline.ts so existence-hidden documents normalize their 403 marker to
  // the same 404 the document loader returns for absent IDs.
  router.get(
    v1Subpath(LIST_DOCUMENT_NODES_ENDPOINT),
    validateContractParam(LIST_DOCUMENT_NODES_ENDPOINT, documentIdParamSchema),
    async (c) => {
      const documentId = c.req.valid("param").id;
      try {
        const nodes = await services.outline.listNodes(c.get("principal"), documentId);
        return contractJson(c, LIST_DOCUMENT_NODES_ENDPOINT, { nodes });
      } catch (err) {
        rethrowAsResourceNotFound(err, `Document "${documentId}" not found`);
      }
    },
  );

  router.get(
    v1Subpath(LIST_DOCUMENT_BACKLINKS_ENDPOINT),
    validateContractParam(LIST_DOCUMENT_BACKLINKS_ENDPOINT, documentIdParamSchema),
    async (c) => {
      const backlinks = await services.document.listBacklinks(
        c.get("principal"),
        c.req.valid("param").id,
      );
      return contractJson(c, LIST_DOCUMENT_BACKLINKS_ENDPOINT, { backlinks });
    },
  );

  router.get(
    v1Subpath(LIST_DOCUMENT_UNLINKED_MENTIONS_ENDPOINT),
    validateContractParam(LIST_DOCUMENT_UNLINKED_MENTIONS_ENDPOINT, documentIdParamSchema),
    async (c) => {
      const mentions = await services.graph.findUnlinkedMentions(
        c.get("principal"),
        c.req.valid("param").id,
      );
      return contractJson(c, LIST_DOCUMENT_UNLINKED_MENTIONS_ENDPOINT, { mentions });
    },
  );

  router.get(
    v1Subpath(GET_DOCUMENT_GRAPH_ENDPOINT),
    validateContractParam(GET_DOCUMENT_GRAPH_ENDPOINT, documentIdParamSchema),
    validateContractQuery(GET_DOCUMENT_GRAPH_ENDPOINT, documentGraphQuerySchema),
    async (c) => {
      const { depth } = c.req.valid("query");
      const graph = await services.graph.getDocumentGraph(
        c.get("principal"),
        c.req.valid("param").id,
        depth,
      );
      return contractJson(c, GET_DOCUMENT_GRAPH_ENDPOINT, graph);
    },
  );

  router.post(
    v1Subpath(LINK_DOCUMENT_TARGET_ENDPOINT),
    validateContractParam(LINK_DOCUMENT_TARGET_ENDPOINT, documentIdParamSchema),
    validateContractJson(LINK_DOCUMENT_TARGET_ENDPOINT, linkDocumentTargetInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.linkTarget,
        c.get("principal"),
        {
          documentId: c.req.valid("param").id,
          targetDocumentId: c.req.valid("json").targetDocumentId,
        },
        c.get("execCtx"),
      );
      return contractJson(c, LINK_DOCUMENT_TARGET_ENDPOINT, result);
    },
  );

  router.get(
    v1Subpath(GET_RELATED_DOCUMENTS_ENDPOINT),
    validateContractParam(GET_RELATED_DOCUMENTS_ENDPOINT, documentIdParamSchema),
    validateContractQuery(GET_RELATED_DOCUMENTS_ENDPOINT, relatedDocumentsQuerySchema),
    async (c) => {
      const { limit } = c.req.valid("query");
      const related = await services.semanticSearch.getRelatedDocuments(
        c.get("principal"),
        c.req.valid("param").id,
        limit,
      );
      return contractJson(c, GET_RELATED_DOCUMENTS_ENDPOINT, { related });
    },
  );
}

export function registerDocumentRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  const commands = createDocumentRouteCommands(services);
  registerDocumentReadRoutes(router, services);
  registerDocumentCrudRoutes(router, services, commands);
  registerDocumentRevisionRoutes(router, services, commands);
  registerDocumentGraphRoutes(router, services, commands);
  registerDocumentTransferRoutes(router, services);
}
