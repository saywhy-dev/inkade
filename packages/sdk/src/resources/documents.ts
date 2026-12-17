import type {
  AttachmentId,
  AuditBatchId,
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
  ImportConflictPolicy,
  OutlineNode,
  OutlineNodeId,
  PaginatedDocumentListResponse,
  PatchDocumentSectionInput,
  RelatedDocumentHit,
  RevisionDiffResult,
  ScaffoldDocumentInput,
  SpaceId,
  UnlinkedMentionItem,
  UpdateDocumentInput,
  UpdateViewerContextInput,
  ViewerContextSnapshot,
} from "@inkade/core";
import { isInkadeApiError } from "../errors.ts";
import { buildMultipartBody, buildQuery, type InkadeHttpTransport } from "../http-transport.ts";
import type { DocumentListFilter } from "../query-keys.ts";

export interface ListDocumentsParams extends DocumentListFilter {
  readonly trashedOnly?: boolean | undefined;
  readonly unreadOnly?: boolean | undefined;
  readonly q?: string | undefined;
}

export interface ListRevisionsParams {
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

export interface DailyOutlineResponse {
  readonly document: DocumentRecord;
  readonly nodes: readonly OutlineNode[];
  readonly created: boolean;
}

export interface RevisionDiffResponse {
  readonly documentId: DocumentId;
  readonly fromVersion: number;
  readonly toVersion: number;
  readonly diff: RevisionDiffResult;
}

export interface LinkDocumentTargetResponse {
  readonly document: DocumentRecord;
  readonly linked: boolean;
  readonly alreadyLinked: boolean;
  readonly createdNodeId: OutlineNodeId | null;
}

export interface UpdateViewerContextResponse {
  readonly cleared: boolean;
  readonly context: ViewerContextSnapshot | null;
}

interface ImportDocxResponse {
  readonly document: DocumentRecord;
  readonly attachmentIds: readonly AttachmentId[];
  readonly batchId: AuditBatchId;
  readonly warnings: readonly string[];
}

type ImportDocxInput = {
  readonly filename?: string | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly title?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly conflictPolicy?: ImportConflictPolicy | undefined;
} & ({ readonly file: Blob } | { readonly contentBase64: string });

export interface DocumentsResource {
  list(params?: ListDocumentsParams): Promise<readonly DocumentSummary[]>;
  listPage(params?: ListDocumentsParams): Promise<PaginatedDocumentListResponse>;
  get(documentId: DocumentId): Promise<DocumentRecord>;
  getDaily(date: string): Promise<DailyOutlineResponse>;
  create(
    input: CreateDocumentInput,
    options?: {
      readonly keepalive?: boolean | undefined;
      readonly idempotencyKey?: string | undefined;
    },
  ): Promise<DocumentRecord>;
  scaffold(input: ScaffoldDocumentInput): Promise<DocumentRecord>;
  update(
    documentId: DocumentId,
    input: UpdateDocumentInput,
    options?: { readonly keepalive?: boolean | undefined },
  ): Promise<DocumentRecord>;
  batchTriage(input: BatchTriageDocumentsInput): Promise<BatchTriageDocumentsResponse>;
  patchSection(documentId: DocumentId, input: PatchDocumentSectionInput): Promise<DocumentRecord>;
  trash(documentId: DocumentId): Promise<DocumentRecord>;
  restore(documentId: DocumentId): Promise<DocumentRecord>;
  attestOwner(
    documentId: DocumentId,
    input?: {
      readonly expectedVersion?: number | undefined;
      readonly expectedContentHash?: string | undefined;
    },
  ): Promise<DocumentRecord>;
  delete(
    documentId: DocumentId,
    options?: { readonly hard?: boolean | undefined },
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
    options?: { readonly expectedVersion?: number | undefined },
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

function buildDocumentsQuery(params: ListDocumentsParams = {}): string {
  return buildQuery({
    spaceId: params.spaceId,
    kind: params.kind,
    tag: params.tag,
    pinnedOnly: params.pinnedOnly,
    includeTrashed: params.includeTrashed,
    trashedOnly: params.trashedOnly,
    unreadOnly: params.unreadOnly,
    q: params.q,
    limit: params.limit,
    offset: params.offset,
  });
}

async function fetchOrEnsureDailyDocument(
  transport: InkadeHttpTransport,
  date: string,
): Promise<DailyOutlineResponse> {
  const path = `/api/v1/documents/daily/${encodeURIComponent(date)}`;
  try {
    return await transport.requestJson<DailyOutlineResponse>(path);
  } catch (err) {
    if (!isInkadeApiError(err) || err.status !== 404) throw err;
    try {
      return await transport.requestJson<DailyOutlineResponse>(path, { method: "POST" });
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
    const res = await transport.requestJson<Partial<PaginatedDocumentListResponse>>(
      `/api/v1/documents${buildDocumentsQuery(params)}`,
    );
    const documents = res.documents ?? [];
    return { documents, total: res.total ?? documents.length, hasMore: Boolean(res.hasMore) };
  };

  return {
    async list(params = {}) {
      return (await listPage(params)).documents;
    },
    listPage,
    async get(documentId) {
      const res = await transport.requestJson<{ readonly document: DocumentRecord }>(
        `/api/v1/documents/${encodeURIComponent(documentId)}`,
      );
      return res.document;
    },
    getDaily: (date) => fetchOrEnsureDailyDocument(transport, date),
    async create(input, options) {
      const res = await transport.requestJson<{ readonly document: DocumentRecord }>(
        "/api/v1/documents",
        {
          method: "POST",
          body: JSON.stringify({ contentMarkdown: "", tags: [], pinned: false, ...input }),
          ...(options?.keepalive ? { keepalive: true } : {}),
          ...(options?.idempotencyKey
            ? { headers: { "Idempotency-Key": options.idempotencyKey } }
            : {}),
        },
      );
      return res.document;
    },
    async scaffold(input) {
      const res = await transport.requestJson<{ readonly document: DocumentRecord }>(
        "/api/v1/documents/scaffold",
        { method: "POST", body: JSON.stringify({ tags: [], pinned: false, ...input }) },
      );
      return res.document;
    },
    async update(documentId, input, options) {
      const res = await transport.requestJson<{ readonly document: DocumentRecord }>(
        `/api/v1/documents/${encodeURIComponent(documentId)}`,
        {
          method: "PATCH",
          body: JSON.stringify(input),
          ...(options?.keepalive ? { keepalive: true } : {}),
        },
      );
      return res.document;
    },
    batchTriage(input) {
      return transport.requestJson<BatchTriageDocumentsResponse>("/api/v1/documents/batch-triage", {
        method: "POST",
        body: JSON.stringify(input),
      });
    },
    async patchSection(documentId, input) {
      const res = await transport.requestJson<{ readonly document: DocumentRecord }>(
        `/api/v1/documents/${encodeURIComponent(documentId)}/patch-section`,
        { method: "POST", body: JSON.stringify({ createIfMissing: false, ...input }) },
      );
      return res.document;
    },
    async trash(documentId) {
      return (await transport.requestJson<{ readonly document: DocumentRecord }>(`/api/v1/documents/${encodeURIComponent(documentId)}/trash`, { method: "POST" })).document;
    },
    async restore(documentId) {
      return (await transport.requestJson<{ readonly document: DocumentRecord }>(`/api/v1/documents/${encodeURIComponent(documentId)}/restore`, { method: "POST" })).document;
    },
    async attestOwner(documentId, input = {}) {
      return (await transport.requestJson<{ readonly document: DocumentRecord }>(`/api/v1/documents/${encodeURIComponent(documentId)}/attest`, { method: "POST", body: JSON.stringify(input) })).document;
    },
    delete: (documentId, options) =>
      transport.requestJson(
        `/api/v1/documents/${encodeURIComponent(documentId)}${buildQuery({ hard: options?.hard })}`,
        { method: "DELETE" },
      ),
    async markAgentUpdateRead(documentId) {
      return (await transport.requestJson<{ readonly document: DocumentRecord }>(`/api/v1/documents/${encodeURIComponent(documentId)}/read-agent-update`, { method: "POST" })).document;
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
      const res = await transport.requestJson<{ readonly revisions: readonly DocumentRevision[] }>(
        `/api/v1/documents/${encodeURIComponent(documentId)}/revisions${buildQuery({
          limit: options?.limit,
          offset: options?.offset,
        })}`,
      );
      return res.revisions;
    },
    getRevisionDiff: (documentId, fromVersion, toVersion) =>
      transport.requestJson<RevisionDiffResponse>(
        `/api/v1/documents/${encodeURIComponent(documentId)}/revisions/diff${buildQuery({ from: fromVersion, to: toVersion })}`,
      ),
    async restoreRevision(documentId, version, options) {
      const res = await transport.requestJson<{ readonly document: DocumentRecord }>(
        `/api/v1/documents/${encodeURIComponent(documentId)}/revisions/${version}/restore`,
        {
          method: "POST",
          ...(options?.expectedVersion !== undefined
            ? { body: JSON.stringify({ expectedVersion: options.expectedVersion }) }
            : {}),
        },
      );
      return res.document;
    },
    async listBacklinks(documentId) {
      const res = await transport.requestJson<{ readonly backlinks: readonly EntityLinkRecord[] }>(
        `/api/v1/documents/${encodeURIComponent(documentId)}/backlinks`,
      );
      return res.backlinks;
    },
    async unlinkedMentions(documentId) {
      const res = await transport.requestJson<{ readonly mentions: readonly UnlinkedMentionItem[] }>(
        `/api/v1/documents/${encodeURIComponent(documentId)}/unlinked-mentions`,
      );
      return res.mentions;
    },
    graph: (documentId, depth = 2) =>
      transport.requestJson<DocumentGraph>(
        `/api/v1/documents/${encodeURIComponent(documentId)}/graph${buildQuery({ depth })}`,
      ),
    linkTarget: (documentId, targetDocumentId) =>
      transport.requestJson<LinkDocumentTargetResponse>(
        `/api/v1/documents/${encodeURIComponent(documentId)}/link-target`,
        { method: "POST", body: JSON.stringify({ targetDocumentId }) },
      ),
    async related(documentId, limit) {
      const res = await transport.requestJson<{ readonly related: readonly RelatedDocumentHit[] }>(
        `/api/v1/documents/${encodeURIComponent(documentId)}/related${buildQuery({ limit })}`,
      );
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
        `/api/v1/documents/${encodeURIComponent(documentId)}/export?format=markdown`,
      );
      return response.text();
    },
    async exportDocx(documentId) {
      const response = await transport.requestRaw(
        `/api/v1/documents/${encodeURIComponent(documentId)}/export?format=docx`,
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
        return transport.requestJson<ImportDocxResponse>("/api/v1/documents/import-docx", {
          method: "POST",
          body: fd,
        });
      }
      return transport.requestJson<ImportDocxResponse>("/api/v1/documents/import-docx", {
        method: "POST",
        body: JSON.stringify(input),
      });
    },
    getViewerContext: () => transport.requestJson<GetViewerContextResult>("/api/v1/viewer-context"),
    updateViewerContext: (input) =>
      transport.requestJson<UpdateViewerContextResponse>("/api/v1/viewer-context", {
        method: "POST",
        body: JSON.stringify(input),
      }),
  };
}

export function createDocumentsResource(transport: InkadeHttpTransport): DocumentsResource {
  return {
    ...createDocumentCrudMethods(transport),
    ...createDocumentRelationMethods(transport),
    ...createDocumentIoMethods(transport),
  };
}
