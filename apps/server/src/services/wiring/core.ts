import type { DocumentId, WorkspaceId } from "@inkade/core";
import { AuditService } from "../audit-service.ts";
import { OramaIndexService } from "../orama-index-service.ts";
import { SemanticSearchService } from "../semantic-search-service.ts";
import { WakeService } from "../wake-service.ts";
import { SpaceService } from "../space-service.ts";
import { OutlineService } from "../outline-service.ts";
import { AttachmentService } from "../attachment-service.ts";
import { DocumentService } from "../document-service.ts";
import { AuditRollbackService } from "../audit-rollback-service.ts";
import { BootstrapService } from "../bootstrap-service.ts";
import { ThreadBindingService } from "../thread-binding-service.ts";
import { SearchService } from "../search-service.ts";
import { TokenService } from "../token-service.ts";
import { ScopeRuleService } from "../scope-rule-service.ts";
import type { CreateInkadeServicesDeps } from "./types.ts";

export interface CoreServices {
  readonly audit: AuditService;
  readonly oramaIndex: OramaIndexService;
  readonly semanticSearch: SemanticSearchService;
  readonly notifyDocumentChanged: (workspaceId: WorkspaceId, documentId: DocumentId) => void;
  readonly wake: WakeService;
  readonly space: SpaceService;
  readonly outline: OutlineService;
  readonly attachment: AttachmentService;
  readonly document: DocumentService;
  readonly auditRollback: AuditRollbackService;
  readonly bootstrap: BootstrapService;
  readonly threadBinding: ThreadBindingService;
  readonly search: SearchService;
  readonly token: TokenService;
  readonly scopeRule: ScopeRuleService;
}

function createCoreIndexing(deps: CreateInkadeServicesDeps) {
  const audit = new AuditService(deps.repos.audit, deps.repos.space);
  const oramaIndex = new OramaIndexService();
  const semanticSearch = new SemanticSearchService(
    {
      ragIndexRepo: deps.repos.ragIndex,
      aiConfigRepo: deps.repos.aiConfig,
      searchFtsRepo: deps.repos.searchFts,
      documentRepo: deps.repos.document,
      outlineRepo: deps.repos.outline,
      spaceRepo: deps.repos.space,
      attachmentRepo: deps.repos.attachment,
    },
    {
      embeddingProvider: deps.embeddingProvider,
      fetchFn: deps.embeddingFetch,
      auditService: audit,
      logger: deps.logger,
      oramaIndex,
    },
  );
  const notifyDocumentChanged = (workspaceId: WorkspaceId, documentId: DocumentId): void => {
    semanticSearch.scheduleIndexDocument(workspaceId, documentId);
    deps.onDocumentChanged?.(workspaceId, documentId);
  };

  const wake = new WakeService(
    {
      tx: deps.repos.tx,
      threadBindingRepo: deps.repos.threadBinding,
      wakeRepo: deps.repos.wake,
      documentRepo: deps.repos.document,
      spaceRepo: deps.repos.space,
    },
    deps.sseHub,
  );
  const space = new SpaceService(deps.repos.space, deps.repos.propertySchema, deps.sseHub);
  const outline = new OutlineService(
    {
      tx: deps.repos.tx,
      documentRepo: deps.repos.document,
      outlineRepo: deps.repos.outline,
      revisionLinkRepo: deps.repos.revisionLink,
      workspaceRepo: deps.repos.workspace,
      spaceRepo: deps.repos.space,
      searchFtsRepo: deps.repos.searchFts,
    },
    deps.sseHub,
    notifyDocumentChanged,
    audit,
    wake,
  );
  const attachment = new AttachmentService(
    deps.repos.attachment,
    deps.repos.document,
    deps.repos.space,
    deps.dataDir,
    { searchFtsRepo: deps.repos.searchFts, onDocumentChanged: notifyDocumentChanged },
  );
  const document = new DocumentService(
    {
      tx: deps.repos.tx,
      documentRepo: deps.repos.document,
      outlineRepo: deps.repos.outline,
      revisionLinkRepo: deps.repos.revisionLink,
      spaceRepo: deps.repos.space,
      propertySchemaRepo: deps.repos.propertySchema,
      attachmentRepo: deps.repos.attachment,
      ragIndexRepo: deps.repos.ragIndex,
      searchFtsRepo: deps.repos.searchFts,
    },
    deps.sseHub,
    notifyDocumentChanged,
    audit,
    (principal, documentId, targetRevisionId, changeSummary, options) =>
      outline.restoreRevisionSnapshot(principal, documentId, targetRevisionId, changeSummary, options),
    wake,
    {
      oramaIndex,
      deleteAttachmentBlobs: (keys) => attachment.deleteBlobsByStorageKeys(keys),
    },
  );
  return { audit, oramaIndex, semanticSearch, notifyDocumentChanged, wake, space, outline, attachment, document };
}

function createCoreSupport(
  deps: CreateInkadeServicesDeps,
  indexing: ReturnType<typeof createCoreIndexing>,
) {
  const { audit, document, outline, wake, notifyDocumentChanged } = indexing;
  const auditRollback = new AuditRollbackService({
    tx: deps.repos.tx,
    auditRepo: deps.repos.audit,
    documentRepo: deps.repos.document,
    revisionLinkRepo: deps.repos.revisionLink,
    spaceRepo: deps.repos.space,
    propertySchemaRepo: deps.repos.propertySchema,
    auditService: audit,
    documentService: document,
    outlineService: outline,
    sseHub: deps.sseHub,
    onDocumentChanged: notifyDocumentChanged,
  });
  const bootstrap = new BootstrapService({
    workspaceRepo: deps.repos.workspace,
    seedRepos: deps.repos,
    auth: deps.auth,
    defaultWorkspaceId: deps.defaultWorkspaceId,
    localAutoAuth: deps.localAutoAuth,
    allowSignup: deps.allowSignup,
  });
  const threadBinding = new ThreadBindingService(
    {
      tx: deps.repos.tx,
      threadBindingRepo: deps.repos.threadBinding,
      documentRepo: deps.repos.document,
      spaceRepo: deps.repos.space,
    },
    deps.sseHub,
    audit,
    wake,
  );
  const search = new SearchService(deps.repos.searchFts, deps.repos.space);
  const token = new TokenService(
    deps.repos.tokenRule,
    deps.repos.space,
    deps.sseHub,
    deps.repos.workspace,
  );
  const scopeRule = new ScopeRuleService(deps.repos.tokenRule, deps.repos.space);

  return { auditRollback, bootstrap, threadBinding, search, token, scopeRule };
}

export function createCoreServices(deps: CreateInkadeServicesDeps): CoreServices {
  const indexing = createCoreIndexing(deps);
  return { ...indexing, ...createCoreSupport(deps, indexing) };
}
