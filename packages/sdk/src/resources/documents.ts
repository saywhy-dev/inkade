import type {
  BatchTriageDocumentsInput,
  BatchTriageDocumentsResponse,
  CreateDocumentInput,
  DocumentGraph,
  DocumentId,
  DocumentRecord,
  DocumentRevision,
  DocumentSummary,
  EntityLinkRecord,
  GetViewerContextResult,
  PaginatedDocumentListResponse,
  PatchDocumentSectionInput,
  RelatedDocumentHit,
  ScaffoldDocumentInput,
  UnlinkedMentionItem,
  UpdateDocumentInput,
  UpdateViewerContextInput,
  ViewerContextSnapshot,
} from "@inkade/core";
import {
  ATTEST_DOCUMENT_ENDPOINT,
  BATCH_TRIAGE_DOCUMENTS_ENDPOINT,
  CREATE_DOCUMENT_ENDPOINT,
  DELETE_DOCUMENT_ENDPOINT,
  ENSURE_DAILY_DOCUMENT_ENDPOINT,
  EXPORT_DOCUMENT_ENDPOINT,
  GET_DAILY_DOCUMENT_ENDPOINT,
  GET_DOCUMENT_ENDPOINT,
  GET_DOCUMENT_GRAPH_ENDPOINT,
  GET_DOCUMENT_REVISION_DIFF_ENDPOINT,
  GET_VIEWER_CONTEXT_ENDPOINT,
  GET_RELATED_DOCUMENTS_ENDPOINT,
  HANDOFF_DOCUMENT_ENDPOINT,
  IMPORT_DOCX_ENDPOINT,
  interpolateEndpointPath,
  LINK_DOCUMENT_TARGET_ENDPOINT,
  LIST_DOCUMENT_BACKLINKS_ENDPOINT,
  LIST_DOCUMENT_REVISIONS_ENDPOINT,
  LIST_DOCUMENT_UNLINKED_MENTIONS_ENDPOINT,
  LIST_DOCUMENTS_ENDPOINT,
  PATCH_DOCUMENT_SECTION_ENDPOINT,
  READ_AGENT_UPDATE_DOCUMENT_ENDPOINT,
  RESTORE_DOCUMENT_ENDPOINT,
  POST_VIEWER_CONTEXT_ENDPOINT,
  RESTORE_DOCUMENT_REVISION_ENDPOINT,
  SCAFFOLD_DOCUMENT_ENDPOINT,
  TRASH_DOCUMENT_ENDPOINT,
  UPDATE_DOCUMENT_ENDPOINT,
  type AttestDocumentInput,
  type ContractRequestInput,
  type CreateDocumentRequestOptions,
  type DailyOutlineResponse as CoreDailyOutlineResponse,
  type DeleteDocumentQueryInput,
  type HandoffDocumentInput,
  type HandoffDocumentResponse,
  type ImportDocxInput,
  type ImportDocxResponse,
  type LinkDocumentTargetResponse as CoreLinkDocumentTargetResponse,
  type ListDocumentsQueryInput,
  type ListRevisionsQueryInput,
  type RestoreDocumentRevisionInput,
  type RevisionDiffResponse as CoreRevisionDiffResponse,
  type UpdateDocumentRequestOptions,
} from "@inkade/core/contracts";
import { isInkadeApiError } from "../errors.ts";
import { buildMultipartBody, buildQuery, type InkadeHttpTransport } from "../http-transport.ts";

export type ListDocumentsParams = ListDocumentsQueryInput;

export type ListRevisionsParams = ListRevisionsQueryInput;

export type DailyOutlineResponse = CoreDailyOutlineResponse;

export type RevisionDiffResponse = CoreRevisionDiffResponse;

export type LinkDocumentTargetResponse = CoreLinkDocumentTargetResponse;

export interface DocumentRevisionsPage {
  readonly revisions: readonly DocumentRevision[];
  readonly total: number;
  readonly hasMore: boolean;
  readonly nextCursor: string | null;
}

export interface UpdateViewerContextResponse {
  readonly cleared: boolean;
  readonly context: ViewerContextSnapshot | null;
}

export interface DocumentsResource {
  list(params?: ListDocumentsParams): Promise<readonly DocumentSummary[]>;
  listPage(params?: ListDocumentsParams): Promise<PaginatedDocumentListResponse>;
  get(documentId: DocumentId): Promise<DocumentRecord>;
  getDaily(date: string): Promise<DailyOutlineResponse>;
  /** Pure read (`GET`) that rejects with 404 when uncreated and never falls back to `POST`. */
  readDaily(date: string): Promise<DailyOutlineResponse>;
  ensureDaily(date: string): Promise<DailyOutlineResponse>;
  create(
    input: CreateDocumentInput,
    options?: CreateDocumentRequestOptions,
  ): Promise<DocumentRecord>;
  scaffold(input: ScaffoldDocumentInput): Promise<DocumentRecord>;
  update(
    documentId: DocumentId,
    input: UpdateDocumentInput,
    options?: UpdateDocumentRequestOptions,
  ): Promise<DocumentRecord>;
  batchTriage(input: BatchTriageDocumentsInput): Promise<BatchTriageDocumentsResponse>;
  handoff(documentId: DocumentId, input: HandoffDocumentInput): Promise<HandoffDocumentResponse>;
  patchSection(documentId: DocumentId, input: PatchDocumentSectionInput): Promise<DocumentRecord>;
  trash(documentId: DocumentId): Promise<DocumentRecord>;
  restore(documentId: DocumentId): Promise<DocumentRecord>;
  attestOwner(documentId: DocumentId, input?: AttestDocumentInput): Promise<DocumentRecord>;
  delete(
    documentId: DocumentId,
    options?: DeleteDocumentQueryInput,
  ): Promise<
    { readonly deleted: boolean; readonly id: DocumentId } | { readonly document: DocumentRecord }
  >;
  markAgentUpdateRead(documentId: DocumentId): Promise<DocumentRecord>;
  listRevisions(
    documentId: DocumentId,
    options?: ListRevisionsParams,
  ): Promise<readonly DocumentRevision[]>;
  listRevisionsPage(
    documentId: DocumentId,
    options?: ListRevisionsParams,
  ): Promise<DocumentRevisionsPage>;
  getRevisionDiff(
    documentId: DocumentId,
    fromVersion: number,
    toVersion: number,
  ): Promise<RevisionDiffResponse>;
  restoreRevision(
    documentId: DocumentId,
    version: number,
    options?: RestoreDocumentRevisionInput,
  ): Promise<DocumentRecord>;
  listBacklinks(documentId: DocumentId): Promise<readonly EntityLinkRecord[]>;
  unlinkedMentions(documentId: DocumentId): Promise<readonly UnlinkedMentionItem[]>;
  graph(documentId: DocumentId, depth?: number): Promise<DocumentGraph>;
  linkTarget(
    documentId: DocumentId,
    targetDocumentId: DocumentId,
  ): Promise<LinkDocumentTargetResponse>;
  related(documentId: DocumentId, limit?: number): Promise<readonly RelatedDocumentHit[]>;
  exportMarkdown(documentId: DocumentId): Promise<string>;
  exportDocx(documentId: DocumentId): Promise<Uint8Array>;
  importDocx(input: ImportDocxInput): Promise<ImportDocxResponse>;
  getViewerContext(): Promise<GetViewerContextResult>;
  updateViewerContext(input: UpdateViewerContextInput): Promise<UpdateViewerContextResponse>;
}

async function fetchOrEnsureDailyDocument(
  transport: InkadeHttpTransport,
  date: string,
): Promise<DailyOutlineResponse> {
  try {
    return await transport.requestContract(GET_DAILY_DOCUMENT_ENDPOINT, { params: { date } });
  } catch (err) {
    if (!isInkadeApiError(err) || err.status !== 404) throw err;
    try {
      return await transport.requestContract(ENSURE_DAILY_DOCUMENT_ENDPOINT, { params: { date } });
    } catch (ensureErr) {
      // Read-only callers keep the original anti-existence-oracle 404 instead of a 403 that
      // would reveal that the Daily space exists but requires append permission.
      if (isInkadeApiError(ensureErr) && ensureErr.status === 403) throw err;
      throw ensureErr;
    }
  }
}

function createDocumentCrudMethods(
  transport: InkadeHttpTransport,
): Pick<
  DocumentsResource,
  | "list"
  | "listPage"
  | "get"
  | "getDaily"
  | "readDaily"
  | "ensureDaily"
  | "create"
  | "scaffold"
  | "update"
  | "batchTriage"
  | "handoff"
  | "patchSection"
  | "trash"
  | "restore"
  | "attestOwner"
  | "delete"
  | "markAgentUpdateRead"
> {
  const listPage = async (
    params: ListDocumentsParams = {},
  ): Promise<PaginatedDocumentListResponse> => {
    const res = await transport.requestContract(LIST_DOCUMENTS_ENDPOINT, { query: params });
    const documents = res.documents ?? [];
    return {
      documents,
      total: res.total ?? documents.length,
      hasMore: Boolean(res.hasMore),
      nextCursor: res.nextCursor ?? null,
    };
  };

  return {
    async list(params = {}) {
      return (await listPage(params)).documents;
    },
    listPage,
    async get(documentId) {
      const res = await transport.requestContract(GET_DOCUMENT_ENDPOINT, {
        params: { id: documentId },
      });
      return res.document;
    },
    getDaily: (date) => fetchOrEnsureDailyDocument(transport, date),
    readDaily: (date) =>
      transport.requestContract(GET_DAILY_DOCUMENT_ENDPOINT, { params: { date } }),
    ensureDaily: (date) =>
      transport.requestContract(ENSURE_DAILY_DOCUMENT_ENDPOINT, { params: { date } }),
    async create(input, options) {
      const res = await transport.requestContract(
        CREATE_DOCUMENT_ENDPOINT,
        {
          body: { contentMarkdown: "", tags: [], pinned: false, ...input },
        },
        {
          ...(options?.keepalive ? { keepalive: true } : {}),
          ...(options?.idempotencyKey
            ? { headers: { "Idempotency-Key": options.idempotencyKey } }
            : {}),
        },
      );
      return res.document;
    },
    async scaffold(input) {
      const res = await transport.requestContract(SCAFFOLD_DOCUMENT_ENDPOINT, {
        body: { tags: [], pinned: false, ...input },
      });
      return res.document;
    },
    async update(documentId, input, options) {
      const res = await transport.requestContract(
        UPDATE_DOCUMENT_ENDPOINT,
        {
          params: { id: documentId },
          body: input,
        },
        options?.keepalive ? { keepalive: true } : undefined,
      );
      return res.document;
    },
    batchTriage(input) {
      return transport.requestContract(BATCH_TRIAGE_DOCUMENTS_ENDPOINT, { body: input });
    },
    handoff(documentId, input) {
      return transport.requestContract(HANDOFF_DOCUMENT_ENDPOINT, {
        params: { id: documentId },
        body: input,
      });
    },
    async patchSection(documentId, input) {
      const res = await transport.requestContract(PATCH_DOCUMENT_SECTION_ENDPOINT, {
        params: { id: documentId },
        body: { createIfMissing: false, ...input },
      });
      return res.document;
    },
    async trash(documentId) {
      const res = await transport.requestContract(TRASH_DOCUMENT_ENDPOINT, {
        params: { id: documentId },
      });
      return res.document;
    },
    async restore(documentId) {
      const res = await transport.requestContract(RESTORE_DOCUMENT_ENDPOINT, {
        params: { id: documentId },
      });
      return res.document;
    },
    async attestOwner(documentId, input = {}) {
      const res = await transport.requestContract(ATTEST_DOCUMENT_ENDPOINT, {
        params: { id: documentId },
        body: input,
      });
      return res.document;
    },
    delete: (documentId, options = {}) =>
      transport.requestContract(DELETE_DOCUMENT_ENDPOINT, {
        params: { id: documentId },
        query: options,
      }),
    async markAgentUpdateRead(documentId) {
      const res = await transport.requestContract(READ_AGENT_UPDATE_DOCUMENT_ENDPOINT, {
        params: { id: documentId },
      });
      return res.document;
    },
  };
}

function createDocumentRelationMethods(
  transport: InkadeHttpTransport,
): Pick<
  DocumentsResource,
  | "listRevisions"
  | "listRevisionsPage"
  | "getRevisionDiff"
  | "restoreRevision"
  | "listBacklinks"
  | "unlinkedMentions"
  | "graph"
  | "linkTarget"
  | "related"
> {
  return {
    async listRevisions(documentId, options) {
      const res = await transport.requestContract(LIST_DOCUMENT_REVISIONS_ENDPOINT, {
        params: { id: documentId },
        query: options,
      });
      return res.revisions;
    },
    async listRevisionsPage(documentId, options) {
      const res = await transport.requestContract(LIST_DOCUMENT_REVISIONS_ENDPOINT, {
        params: { id: documentId },
        query: options,
      });
      return {
        revisions: res.revisions,
        total: res.total ?? res.revisions.length,
        hasMore: Boolean(res.hasMore),
        nextCursor: res.nextCursor ?? null,
      };
    },
    getRevisionDiff: (documentId, fromVersion, toVersion) =>
      transport.requestContract(GET_DOCUMENT_REVISION_DIFF_ENDPOINT, {
        params: { id: documentId },
        query: { from: fromVersion, to: toVersion },
      }),
    async restoreRevision(documentId, version, options) {
      const input: ContractRequestInput<typeof RESTORE_DOCUMENT_REVISION_ENDPOINT> = {
        params: { id: documentId, version: String(version) },
        ...(options?.expectedVersion !== undefined
          ? { body: { expectedVersion: options.expectedVersion } }
          : {}),
      };
      const res = await transport.requestContract(RESTORE_DOCUMENT_REVISION_ENDPOINT, input);
      return res.document;
    },
    async listBacklinks(documentId) {
      const res = await transport.requestContract(LIST_DOCUMENT_BACKLINKS_ENDPOINT, {
        params: { id: documentId },
      });
      return res.backlinks;
    },
    async unlinkedMentions(documentId) {
      const res = await transport.requestContract(LIST_DOCUMENT_UNLINKED_MENTIONS_ENDPOINT, {
        params: { id: documentId },
      });
      return res.mentions;
    },
    graph: (documentId, depth = 2) =>
      transport.requestContract(GET_DOCUMENT_GRAPH_ENDPOINT, {
        params: { id: documentId },
        query: { depth },
      }),
    linkTarget: (documentId, targetDocumentId) =>
      transport.requestContract(LINK_DOCUMENT_TARGET_ENDPOINT, {
        params: { id: documentId },
        body: { targetDocumentId },
      }),
    async related(documentId, limit) {
      const res = await transport.requestContract(GET_RELATED_DOCUMENTS_ENDPOINT, {
        params: { id: documentId },
        query: { limit },
      });
      return res.related;
    },
  };
}

function createDocumentIoMethods(
  transport: InkadeHttpTransport,
): Pick<
  DocumentsResource,
  "exportMarkdown" | "exportDocx" | "importDocx" | "getViewerContext" | "updateViewerContext"
> {
  return {
    async exportMarkdown(documentId) {
      const response = await transport.requestRaw(
        `${interpolateEndpointPath(EXPORT_DOCUMENT_ENDPOINT.path, { id: documentId })}${buildQuery({
          format: "markdown",
        })}`,
      );
      return response.text();
    },
    async exportDocx(documentId) {
      const response = await transport.requestRaw(
        `${interpolateEndpointPath(EXPORT_DOCUMENT_ENDPOINT.path, { id: documentId })}${buildQuery({
          format: "docx",
        })}`,
      );
      return new Uint8Array(await response.arrayBuffer());
    },
    importDocx(input) {
      if ("file" in input) {
        const fd = buildMultipartBody(
          { file: { data: input.file, filename: input.filename ?? "document.docx" } },
          {
            filename: input.filename,
            spaceId: input.spaceId,
            title: input.title,
            conflictPolicy: input.conflictPolicy,
            tags: input.tags,
          },
        );
        return transport.requestJson<ImportDocxResponse>(IMPORT_DOCX_ENDPOINT.path, {
          method: "POST",
          body: fd,
        });
      }
      return transport.requestContract(IMPORT_DOCX_ENDPOINT, { body: input });
    },
    getViewerContext: () => transport.requestContract(GET_VIEWER_CONTEXT_ENDPOINT, {}),
    updateViewerContext: (input) =>
      transport.requestContract(POST_VIEWER_CONTEXT_ENDPOINT, { body: input }),
  };
}

export function createDocumentsResource(transport: InkadeHttpTransport): DocumentsResource {
  return {
    ...createDocumentCrudMethods(transport),
    ...createDocumentRelationMethods(transport),
    ...createDocumentIoMethods(transport),
  };
}
