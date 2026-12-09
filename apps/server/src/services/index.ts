import type { DocumentId, WorkspaceId } from "@inkade/core";
import type { InkadeRepositories } from "@inkade/db";
import type { InkadeAuth } from "../auth/better-auth.ts";
import type { ServerLogger } from "../logger.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import { AiRewriteService, type AiRewriteTestTransport } from "./ai-rewrite-service.ts";
import { AskService, type AskServiceTransport } from "./ask-service.ts";
import { AttachmentService } from "./attachment-service.ts";
import { AuditRollbackService } from "./audit-rollback-service.ts";
import { AuditService } from "./audit-service.ts";
import { IdempotencyService } from "./idempotency-service.ts";
import { BriefingService, type BriefingServiceTransport } from "./briefing-service.ts";
import { BootstrapService } from "./bootstrap-service.ts";
import { CalendarService } from "./calendar-service.ts";
import type { DnsResolver, FetchFn } from "../lib/ssrf-fetch.ts";
import { ClipperService } from "./clipper-service.ts";
import { ContextPackService } from "./context-pack-service.ts";
import { DocumentService } from "./document-service.ts";
import { ExportService } from "./export-service.ts";
import { GraphService } from "./graph-service.ts";
import { HighlightService } from "./highlight-service.ts";
import { ImportService } from "./import-service.ts";
import { IngestService, type IngestServiceTransport } from "./ingest-service.ts";
import { OramaIndexService } from "./orama-index-service.ts";
import { OutlineService } from "./outline-service.ts";
import { PdfService, type PdfServiceTransport } from "./pdf-service.ts";
import { PreferencesService } from "./preferences-service.ts";
import { PublicSiteService } from "./public-site-service.ts";
import { SavedViewService } from "./saved-view-service.ts";
import { ScopeRuleService } from "./scope-rule-service.ts";
import { SearchService } from "./search-service.ts";
import {
  SemanticSearchService,
  type EmbeddingFetchFn,
  type EmbeddingProvider,
} from "./semantic-search-service.ts";
import { ShareService } from "./share-service.ts";
import { SpaceService } from "./space-service.ts";
import {
  resolveOrCreateServerInstanceId,
  SyncBlobStore,
  SyncChecksumsService,
  SyncPullService,
  SyncPushService,
} from "./sync/index.ts";
import { TaskService } from "./task-service.ts";
import { TemplateService } from "./template-service.ts";
import { ThreadBindingService } from "./thread-binding-service.ts";
import { TokenService } from "./token-service.ts";
import { ViewQueryService } from "./view-query-service.ts";
import { ViewerContextStore } from "./viewer-context-store.ts";
import { WakeService } from "./wake-service.ts";
import {
  ArtifactService,
  resolveSandboxRuntimeConfig,
  type SandboxRuntimeConfig,
} from "./artifact-service.ts";
import { WorkspaceHealthService } from "./workspace-health-service.ts";
import { WorkspaceSaasService } from "./workspace-saas-service.ts";
import { WorkspaceStatsService } from "./workspace-stats-service.ts";

export interface InkadeServices {
  readonly idempotency: IdempotencyService;
  readonly artifact: ArtifactService;
  readonly space: SpaceService;
  readonly document: DocumentService;
  readonly outline: OutlineService;
  readonly threadBinding: ThreadBindingService;
  readonly wake: WakeService;
  readonly viewerContext: ViewerContextStore;
  readonly search: SearchService;
  readonly token: TokenService;
  readonly scopeRule: ScopeRuleService;
  readonly attachment: AttachmentService;
  readonly export: ExportService;
  readonly audit: AuditService;
  readonly auditRollback: AuditRollbackService;
  readonly bootstrap: BootstrapService;
  readonly highlight: HighlightService;
  readonly template: TemplateService;
  readonly share: ShareService;
  readonly savedView: SavedViewService;
  readonly workspaceStats: WorkspaceStatsService;
  readonly graph: GraphService;
  readonly clipper: ClipperService;
  readonly semanticSearch: SemanticSearchService;
  readonly oramaIndex: OramaIndexService;
  readonly aiRewrite: AiRewriteService;
  readonly ask: AskService;
  readonly contextPack: ContextPackService;
  readonly preferences: PreferencesService;
  readonly task: TaskService;
  readonly calendar: CalendarService;
  readonly viewQuery: ViewQueryService;
  readonly importHub: ImportService;
  readonly pdf: PdfService;
  readonly ingest: IngestService;
  readonly briefing: BriefingService;
  readonly publicSite: PublicSiteService;
  readonly workspaceHealth: WorkspaceHealthService;
  readonly workspaceSaas: WorkspaceSaasService;
  readonly serverInstanceId: string;
  readonly syncBlobStore: SyncBlobStore;
  readonly syncPush: SyncPushService;
  readonly syncPull: SyncPullService;
  readonly syncChecksums: SyncChecksumsService;
}

export interface CreateInkadeServicesDeps {
  readonly repos: InkadeRepositories;
  readonly auth: InkadeAuth;
  readonly sseHub: SseHub;
  readonly dataDir: string;
  readonly defaultWorkspaceId: WorkspaceId;
  readonly localAutoAuth: boolean;
  readonly allowSignup?: boolean | undefined;
  readonly sandboxRuntimeConfig?: SandboxRuntimeConfig | undefined;
  readonly logger?: ServerLogger | undefined;
  readonly clipperResolveDns?: DnsResolver | undefined;
  readonly clipperFetch?: FetchFn | undefined;
  readonly calendarResolveDns?: DnsResolver | undefined;
  readonly calendarFetch?: FetchFn | undefined;
  readonly embeddingProvider?: EmbeddingProvider | undefined;
  readonly embeddingFetch?: EmbeddingFetchFn | undefined;
  readonly aiRewriteTransport?: AiRewriteTestTransport | undefined;
  readonly askTransport?: AskServiceTransport | undefined;
  readonly pdfTransport?: PdfServiceTransport | undefined;
  readonly ingestTransport?: IngestServiceTransport | undefined;
  readonly briefingTransport?: BriefingServiceTransport | undefined;
  readonly onDocumentChanged?: ((workspaceId: WorkspaceId, documentId: DocumentId) => void) | undefined;
}

export function createInkadeServices(deps: CreateInkadeServicesDeps): InkadeServices {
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
  const notifyDocumentChanged = (workspaceId: WorkspaceId, documentId: DocumentId) => {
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
  const space = new SpaceService(
    deps.repos.space,
    deps.repos.propertySchema,
    deps.sseHub,
  );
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
    {
      searchFtsRepo: deps.repos.searchFts,
      onDocumentChanged: notifyDocumentChanged,
    },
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
  const exportService = new ExportService(
    deps.repos.document,
    deps.repos.outline,
    deps.repos.space,
    deps.repos.propertySchema,
    document,
    audit,
    attachment,
  );
  const aiRewrite = new AiRewriteService(
    {
      aiConfigRepo: deps.repos.aiConfig,
      documentRepo: deps.repos.document,
      spaceRepo: deps.repos.space,
    },
    audit,
    deps.aiRewriteTransport,
  );
  const highlight = new HighlightService(
    deps.repos.revisionLink,
    deps.repos.document,
    deps.repos.space,
    deps.sseHub,
    wake,
    deps.repos.threadBinding,
    {
      documentService: document,
      aiRewriteService: aiRewrite,
    },
  );
  const template = new TemplateService(
    {
      workspaceRepo: deps.repos.workspace,
      documentRepo: deps.repos.document,
      outlineRepo: deps.repos.outline,
      spaceRepo: deps.repos.space,
    },
    deps.sseHub,
    document,
    outline,
    audit,
  );
  const share = new ShareService(
    deps.repos.space,
    deps.repos.share,
    deps.repos.propertySchema,
    deps.repos.document,
    deps.repos.outline,
    deps.sseHub,
    deps.repos.attachment,
  );
  const savedView = new SavedViewService(
    deps.repos.workspace,
    deps.repos.space,
    deps.sseHub,
  );
  const workspaceStats = new WorkspaceStatsService({
    documentRepo: deps.repos.document,
    threadBindingRepo: deps.repos.threadBinding,
    briefingRepo: deps.repos.briefing,
    storageStatsRepo: deps.repos.storageStats,
    spaceRepo: deps.repos.space,
  });
  const graph = new GraphService(
    {
      documentRepo: deps.repos.document,
      outlineRepo: deps.repos.outline,
      revisionLinkRepo: deps.repos.revisionLink,
      spaceRepo: deps.repos.space,
      ragIndexRepo: deps.repos.ragIndex,
    },
    document,
  );
  const publicSite = new PublicSiteService({
    spaceRepo: deps.repos.space,
    publicSiteRepo: deps.repos.publicSite,
    propertySchemaRepo: deps.repos.propertySchema,
    workspaceRepo: deps.repos.workspace,
    documentRepo: deps.repos.document,
    outlineRepo: deps.repos.outline,
    revisionLinkRepo: deps.repos.revisionLink,
    attachmentRepo: deps.repos.attachment,
  });
  const clipper = new ClipperService({
    spaceRepo: deps.repos.space,
    documentRepo: deps.repos.document,
    revisionLinkRepo: deps.repos.revisionLink,
    threadBindingRepo: deps.repos.threadBinding,
    logger: deps.logger,
    documentService: document,
    attachmentService: attachment,
    resolveDns: deps.clipperResolveDns,
    fetchFn: deps.clipperFetch,
  });
  const preferences = new PreferencesService(deps.repos.preferences, deps.sseHub);
  const task = new TaskService(
    {
      tx: deps.repos.tx,
      outlineRepo: deps.repos.outline,
      documentRepo: deps.repos.document,
      spaceRepo: deps.repos.space,
      threadBindingRepo: deps.repos.threadBinding,
    },
    outline,
    document,
  );
  const calendar = new CalendarService(
    {
      calendarRepo: deps.repos.calendar,
      spaceRepo: deps.repos.space,
    },
    deps.sseHub,
    {
      fetchFn: deps.calendarFetch ?? deps.clipperFetch,
      resolveDns: deps.calendarResolveDns ?? deps.clipperResolveDns,
    },
  );
  const viewQuery = new ViewQueryService(
    deps.repos.document,
    deps.repos.space,
    deps.repos.propertySchema,
  );
  const ask = new AskService(
    {
      aiConfigRepo: deps.repos.aiConfig,
      documentRepo: deps.repos.document,
      spaceRepo: deps.repos.space,
      revisionLinkRepo: deps.repos.revisionLink,
      workspaceRepo: deps.repos.workspace,
      semanticSearch,
      viewQuery,
    },
    audit,
    deps.askTransport ?? deps.aiRewriteTransport,
  );
  const contextPack = new ContextPackService(
    {
      contextPackRepo: deps.repos.contextPack,
      documentRepo: deps.repos.document,
      outlineRepo: deps.repos.outline,
      revisionLinkRepo: deps.repos.revisionLink,
      spaceRepo: deps.repos.space,
      workspaceRepo: deps.repos.workspace,
      tokenRuleRepo: deps.repos.tokenRule,
      auditRepo: deps.repos.audit,
      viewQuery,
    },
    deps.sseHub,
    audit,
  );

  const importHub = new ImportService({
    documentRepo: deps.repos.document,
    revisionLinkRepo: deps.repos.revisionLink,
    spaceRepo: deps.repos.space,
    propertySchemaRepo: deps.repos.propertySchema,
    documentService: document,
    attachmentService: attachment,
    auditService: audit,
    sseHub: deps.sseHub,
    onDocumentChanged: notifyDocumentChanged,
  });
  const pdf = new PdfService(
    {
      attachmentRepo: deps.repos.attachment,
      documentRepo: deps.repos.document,
      outlineRepo: deps.repos.outline,
      spaceRepo: deps.repos.space,
      searchFtsRepo: deps.repos.searchFts,
      aiConfigRepo: deps.repos.aiConfig,
      attachmentService: attachment,
      documentService: document,
      outlineService: outline,
      sseHub: deps.sseHub,
      onDocumentChanged: notifyDocumentChanged,
    },
    deps.pdfTransport,
  );
  const ingest = new IngestService(
    {
      ingestRepo: deps.repos.ingest,
      aiConfigRepo: deps.repos.aiConfig,
      attachmentRepo: deps.repos.attachment,
      documentRepo: deps.repos.document,
      spaceRepo: deps.repos.space,
      documentService: document,
      outlineService: outline,
      attachmentService: attachment,
      aiRewriteService: aiRewrite,
      auditService: audit,
      sseHub: deps.sseHub,
      onDocumentChanged: notifyDocumentChanged,
    },
    deps.ingestTransport,
  );
  const briefing = new BriefingService(
    {
      threadBindingRepo: deps.repos.threadBinding,
      briefingRepo: deps.repos.briefing,
      ingestRepo: deps.repos.ingest,
      contextPackRepo: deps.repos.contextPack,
      aiConfigRepo: deps.repos.aiConfig,
      documentRepo: deps.repos.document,
      outlineRepo: deps.repos.outline,
      spaceRepo: deps.repos.space,
      tokenRuleRepo: deps.repos.tokenRule,
      revisionLinkRepo: deps.repos.revisionLink,
      documentService: document,
      outlineService: outline,
      contextPackService: contextPack,
      semanticSearch,
      threadBindingService: threadBinding,
      auditService: audit,
      sseHub: deps.sseHub,
      onDocumentChanged: notifyDocumentChanged,
    },
    deps.briefingTransport,
  );
  const viewerContext = new ViewerContextStore({
    documentRepo: deps.repos.document,
    spaceRepo: deps.repos.space,
  });
  const artifact = new ArtifactService(
    {
      attachmentRepo: deps.repos.attachment,
      documentRepo: deps.repos.document,
      spaceRepo: deps.repos.space,
      tokenRuleRepo: deps.repos.tokenRule,
    },
    {
      sseHub: deps.sseHub,
      runtimeConfig: deps.sandboxRuntimeConfig ?? resolveSandboxRuntimeConfig(),
      viewQueryService: viewQuery,
      attachmentService: attachment,
      highlightService: highlight,
      documentService: document,
      auditService: audit,
    },
  );

  const workspaceHealth = new WorkspaceHealthService({
    documentService: document,
    revisionLinkRepo: deps.repos.revisionLink,
    auditService: audit,
  });
  const workspaceSaas = new WorkspaceSaasService({
    tx: deps.repos.tx,
    workspaceRepo: deps.repos.workspace,
    spaceRepo: deps.repos.space,
    sseHub: deps.sseHub,
  });

  const serverInstanceId = resolveOrCreateServerInstanceId(deps.dataDir);
  const syncBlobStore = new SyncBlobStore(deps.dataDir);
  const syncPush = new SyncPushService({
    tx: deps.repos.tx,
    syncRepo: deps.repos.sync,
    spaceRepo: deps.repos.space,
    documentRepo: deps.repos.document,
    outlineRepo: deps.repos.outline,
    revisionLinkRepo: deps.repos.revisionLink,
    propertySchemaRepo: deps.repos.propertySchema,
    workspaceRepo: deps.repos.workspace,
    preferencesRepo: deps.repos.preferences,
    attachmentRepo: deps.repos.attachment,
    sseHub: deps.sseHub,
    documentService: document,
    outlineService: outline,
    blobReader: syncBlobStore,
  });
  const syncPull = new SyncPullService({
    syncRepo: deps.repos.sync,
    spaceRepo: deps.repos.space,
    getServerInstanceId: () => serverInstanceId,
  });
  const syncChecksums = new SyncChecksumsService({
    syncRepo: deps.repos.sync,
    spaceRepo: deps.repos.space,
  });

  const idempotency = new IdempotencyService(deps.repos.idempotency);

  return {
    idempotency,
    artifact,
    space,
    document,
    outline,
    threadBinding,
    wake,
    viewerContext,
    search,
    token,
    scopeRule,
    attachment,
    export: exportService,
    audit,
    auditRollback,
    bootstrap,
    highlight,
    template,
    share,
    savedView,
    workspaceStats,
    graph,
    clipper,
    semanticSearch,
    oramaIndex,
    aiRewrite,
    ask,
    contextPack,
    preferences,
    task,
    calendar,
    viewQuery,
    importHub,
    pdf,
    ingest,
    briefing,
    publicSite,
    workspaceHealth,
    workspaceSaas,
    serverInstanceId,
    syncBlobStore,
    syncPush,
    syncPull,
    syncChecksums,
  };
}

export {
  AiRewriteService,
  ArtifactService,
  AskService,
  AttachmentService,
  AuditRollbackService,
  AuditService,
  BootstrapService,
  BriefingService,
  CalendarService,
  ClipperService,
  ContextPackService,
  DocumentService,
  ExportService,
  GraphService,
  HighlightService,
  ImportService,
  IngestService,
  OramaIndexService,
  OutlineService,
  PdfService,
  PreferencesService,
  PublicSiteService,
  resolveSandboxRuntimeConfig,
  SavedViewService,
  ScopeRuleService,
  SearchService,
  SemanticSearchService,
  ShareService,
  SpaceService,
  SyncBlobStore,
  SyncChecksumsService,
  SyncPullService,
  SyncPushService,
  TaskService,
  TemplateService,
  ThreadBindingService,
  TokenService,
  ViewQueryService,
  ViewerContextStore,
  WakeService,
  WorkspaceHealthService,
  WorkspaceSaasService,
  WorkspaceStatsService,
};
export type { BriefingServiceTransport } from "./briefing-service.ts";
export type { BridgeRequestContext } from "../application/execution-context.ts";
export type { EnqueueWakeInput } from "./wake-service.ts";
