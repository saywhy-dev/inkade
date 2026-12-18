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
  attestDocumentEndpoint,
  batchTriageDocumentsEndpoint,
  createDocumentEndpoint,
  deleteDocumentEndpoint,
  ensureDailyDocumentEndpoint,
  exportDocumentEndpoint,
  getDailyDocumentEndpoint,
  getDocumentEndpoint,
  getDocumentGraphEndpoint,
  getDocumentRevisionDiffEndpoint,
  GET_VIEWER_CONTEXT_ENDPOINT,
  getRelatedDocumentsEndpoint,
  handoffDocumentEndpoint,
  importDocxEndpoint,
  interpolateEndpointPath,
  linkDocumentTargetEndpoint,
  listDocumentBacklinksEndpoint,
  listDocumentRevisionsEndpoint,
  listDocumentUnlinkedMentionsEndpoint,
  listDocumentsEndpoint,
  patchDocumentSectionEndpoint,
  readAgentUpdateDocumentEndpoint,
  restoreDocumentEndpoint,
  POST_VIEWER_CONTEXT_ENDPOINT,
  restoreDocumentRevisionEndpoint,
  scaffoldDocumentEndpoint,
  trashDocumentEndpoint,
  updateDocumentEndpoint,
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

export interface UpdateViewerContextResponse {
  readonly cleared: boolean;
  readonly context: ViewerContextSnapshot | null;
}

export interface DocumentsResource {
  list(params?: ListDocumentsParams): Promise<readonly DocumentSummary[]>;
  listPage(params?: ListDocumentsParams): Promise<PaginatedDocumentListResponse>;
  get(documentId: DocumentId): Promise<DocumentRecord>;
  getDaily(date: string): Promise<DailyOutlineResponse>;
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
    return await transport.requestContract(getDailyDocumentEndpoint, { params: { date } });
  } catch (err) {
    if (!isInkadeApiError(err) || err.status !== 404) throw err;
    try {
      return await transport.requestContract(ensureDailyDocumentEndpoint, { params: { date } });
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
    const res = await transport.requestContract(listDocumentsEndpoint, { query: params });
    const documents = res.documents ?? [];
    return { documents, total: res.total ?? documents.length, hasMore: Boolean(res.hasMore) };
  };

  return {
    async list(params = {}) {
      return (await listPage(params)).documents;
    },
    listPage,
    async get(documentId) {
      const res = await transport.requestContract(getDocumentEndpoint, {
        params: { id: documentId },
      });
      return res.document;
    },
    getDaily: (date) => fetchOrEnsureDailyDocument(transport, date),
    async create(input, options) {
      const res = await transport.requestContract(
        createDocumentEndpoint,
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
      const res = await transport.requestContract(scaffoldDocumentEndpoint, {
        body: { tags: [], pinned: false, ...input },
      });
      return res.document;
    },
    async update(documentId, input, options) {
      const res = await transport.requestContract(
        updateDocumentEndpoint,
        {
          params: { id: documentId },
          body: input,
        },
        options?.keepalive ? { keepalive: true } : undefined,
      );
      return res.document;
    },
    batchTriage(input) {
      return transport.requestContract(batchTriageDocumentsEndpoint, { body: input });
    },
    handoff(documentId, input) {
      return transport.requestContract(handoffDocumentEndpoint, {
        params: { id: documentId },
        body: input,
      });
    },
    async patchSection(documentId, input) {
      const res = await transport.requestContract(patchDocumentSectionEndpoint, {
        params: { id: documentId },
        body: { createIfMissing: false, ...input },
      });
      return res.document;
    },
    async trash(documentId) {
      const res = await transport.requestContract(trashDocumentEndpoint, {
        params: { id: documentId },
      });
      return res.document;
    },
    async restore(documentId) {
      const res = await transport.requestContract(restoreDocumentEndpoint, {
        params: { id: documentId },
      });
      return res.document;
    },
    async attestOwner(documentId, input = {}) {
      const res = await transport.requestContract(attestDocumentEndpoint, {
        params: { id: documentId },
        body: input,
      });
      return res.document;
    },
    delete: (documentId, options) =>
      transport.requestContract(deleteDocumentEndpoint, {
        params: { id: documentId },
        query: { hard: options?.hard },
      }),
    async markAgentUpdateRead(documentId) {
      const res = await transport.requestContract(readAgentUpdateDocumentEndpoint, {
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
      const res = await transport.requestContract(listDocumentRevisionsEndpoint, {
        params: { id: documentId },
        query: options,
      });
      return res.revisions;
    },
    getRevisionDiff: (documentId, fromVersion, toVersion) =>
      transport.requestContract(getDocumentRevisionDiffEndpoint, {
        params: { id: documentId },
        query: { from: fromVersion, to: toVersion },
      }),
    async restoreRevision(documentId, version, options) {
      const input: ContractRequestInput<typeof restoreDocumentRevisionEndpoint> = {
        params: { id: documentId, version: String(version) },
        ...(options?.expectedVersion !== undefined
          ? { body: { expectedVersion: options.expectedVersion } }
          : {}),
      };
      const res = await transport.requestContract(restoreDocumentRevisionEndpoint, input);
      return res.document;
    },
    async listBacklinks(documentId) {
      const res = await transport.requestContract(listDocumentBacklinksEndpoint, {
        params: { id: documentId },
      });
      return res.backlinks;
    },
    async unlinkedMentions(documentId) {
      const res = await transport.requestContract(listDocumentUnlinkedMentionsEndpoint, {
        params: { id: documentId },
      });
      return res.mentions;
    },
    graph: (documentId, depth = 2) =>
      transport.requestContract(getDocumentGraphEndpoint, {
        params: { id: documentId },
        query: { depth },
      }),
    linkTarget: (documentId, targetDocumentId) =>
      transport.requestContract(linkDocumentTargetEndpoint, {
        params: { id: documentId },
        body: { targetDocumentId },
      }),
    async related(documentId, limit) {
      const res = await transport.requestContract(getRelatedDocumentsEndpoint, {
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
        `${interpolateEndpointPath(exportDocumentEndpoint.path, { id: documentId })}${buildQuery({
          format: "markdown",
        })}`,
      );
      return response.text();
    },
    async exportDocx(documentId) {
      const response = await transport.requestRaw(
        `${interpolateEndpointPath(exportDocumentEndpoint.path, { id: documentId })}${buildQuery({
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
        return transport.requestJson<ImportDocxResponse>(importDocxEndpoint.path, {
          method: "POST",
          body: fd,
        });
      }
      return transport.requestContract(importDocxEndpoint, { body: input });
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
