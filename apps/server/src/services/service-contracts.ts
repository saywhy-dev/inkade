import type { DocumentId, WorkspaceId } from "@inkade/core";
import type { InkadeDbKernel, SeedMode } from "@inkade/db";
import type { CommandPipeline } from "../application/command-pipeline.ts";
import type { InkadeAuth } from "../auth/better-auth.ts";
import type { PrincipalResolver } from "../auth/principal-resolver.ts";
import type { ResolvedMemoryProfile } from "../lib/memory-profile.ts";
import type { DnsResolver, FetchFn, SafeFetchTestTransport } from "../lib/ssrf-fetch.ts";
import type { ServerLogger } from "../logger.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { AiRewriteService, AiRewriteTestTransport } from "./ai-rewrite-service.ts";
import type { ArtifactService, SandboxRuntimeConfig } from "./artifact-service.ts";
import type { AskService, AskServiceTransport } from "./ask-service.ts";
import type { AttachmentService } from "./attachment-service.ts";
import type { BlobObjectStore } from "./blob/object-store.ts";
import type { BlobStoreConfig } from "./blob/blob-store-config.ts";
import type { AuditRollbackService } from "./audit-rollback-service.ts";
import type { AuditService } from "./audit-service.ts";
import type { BootstrapService } from "./bootstrap-service.ts";
import type {
  AudioProcessorHook,
  BlobProcessorRegistry,
  ImageOcrHook,
} from "./blob/processor-registry.ts";
import type { BriefingService, BriefingServiceTransport } from "./briefing-service.ts";
import type { CalendarService } from "./calendar-service.ts";
import type { ClipperService } from "./clipper-service.ts";
import type { ContextPackService } from "./context-pack-service.ts";
import type { DocumentService } from "./document-service.ts";
import type { EntityCommentService } from "./entity-comment-service.ts";
import type { EntityLinkService } from "./entity-link-service.ts";
import type { EntityPropertySchemaService } from "./entity-property-schema-service.ts";
import type { ExportService } from "./export-service.ts";
import type { FtsIndexJobRunner } from "./fts-index-job-runner.ts";
import type { GraphService } from "./graph-service.ts";
import type { GuidanceService } from "./guidance-service.ts";
import type { IdempotencyService } from "./idempotency-service.ts";
import type { ImportService } from "./import-service.ts";
import type { IngestService, IngestServiceTransport } from "./ingest-service.ts";
import type { InboxFeedService } from "./inbox-feed-service.ts";
import type { ComputeJobRunner } from "./compute/compute-job-runner.ts";
import type { JobActivityNotifier } from "./worker/job-notifier.ts";
import type { LocalJobLoop } from "./worker/local-job-loop.ts";
import type { MigrationTargetService } from "./migration-target-service.ts";
import type { ObjectService } from "./object/object-service.ts";
import type { ObjectCommands } from "./object/commands.ts";
import type { ObjectTypeService } from "./object/object-type-service.ts";
import type { CompactVectorIndex } from "./semantic/compact-vector-index.ts";
import type { OutlineService } from "./outline-service.ts";
import type { PdfService, PdfServiceTransport } from "./pdf-service.ts";
import type { PreferencesService } from "./preferences-service.ts";
import type { ProjectService } from "./project-service.ts";
import type { PublicSiteService } from "./public-site-service.ts";
import type { SavedViewService } from "./saved-view-service.ts";
import type { ScopeRuleService } from "./scope-rule-service.ts";
import type { SearchService } from "./search-service.ts";
import type {
  EmbeddingFetchFn,
  EmbeddingProvider,
  SemanticSearchService,
} from "./semantic-search-service.ts";
import type { ShareService } from "./share-service.ts";
import type { SpaceService } from "./space-service.ts";
import type {
  SyncBlobStore,
  SyncChecksumsService,
  SyncPullService,
  SyncPushService,
} from "./sync/index.ts";
import type { TagService } from "./tag-service.ts";
import type { TaskService } from "./task-service.ts";
import type { TemplateService } from "./template-service.ts";
import type { ThreadBindingService } from "./thread-binding-service.ts";
import type { TokenService } from "./token-service.ts";
import type { ViewQueryService } from "./view-query-service.ts";
import type { ViewerContextStore } from "./viewer-context-store.ts";
import type { WakeService } from "./wake-service.ts";
import type { WorkflowStateService } from "./workflow-state-service.ts";
import type { WorkspaceHealthService } from "./workspace-health-service.ts";
import type { WorkspaceSaasService } from "./workspace-saas-service.ts";
import type { WorkspaceRuntimeInfo, WorkspaceStatsService } from "./workspace-stats-service.ts";

/**
 * Every long-lived server service, all of them sharing one `InkadeDbKernel` handle/transaction
 * runner. This is the published surface `create-services.ts` fills in; nothing here is optional,
 * so a missing wiring line is a compile error rather than a runtime surprise.
 */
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
  readonly blobProcessors: BlobProcessorRegistry;
  readonly export: ExportService;
  readonly audit: AuditService;
  readonly auditRollback: AuditRollbackService;
  readonly bootstrap: BootstrapService;
  readonly migrationTarget: MigrationTargetService;
  readonly project: ProjectService;
  readonly workflowState: WorkflowStateService;
  readonly entityComment: EntityCommentService;
  readonly entityLink: EntityLinkService;
  readonly entityPropertySchema: EntityPropertySchemaService;
  readonly objectTypes: ObjectTypeService;
  readonly objects: ObjectService;
  readonly objectCommands: ObjectCommands;
  readonly guidance: GuidanceService;
  readonly template: TemplateService;
  readonly share: ShareService;
  readonly savedView: SavedViewService;
  readonly workspaceStats: WorkspaceStatsService;
  readonly graph: GraphService;
  readonly clipper: ClipperService;
  readonly semanticSearch: SemanticSearchService;
  /**
   * Fan-out every background writer uses after a document changed (FTS wake, semantic index,
   * attachment FTS). Exposed on the container so `remote` mode can reuse the same post-commit
   * signal for `/internal/worker/jobs/complete` instead of inventing a second one.
   */
  readonly notifyDocumentChanged: (workspaceId: WorkspaceId, documentId: DocumentId) => void;
  readonly ftsIndexJobRunner: FtsIndexJobRunner;
  /** In-memory wake-ups for durable jobs (sync PDF upload waiters + claim long polls). */
  readonly jobNotifier: JobActivityNotifier;
  /** `embedded` (`INKADE_WORKER_MODE`) consumer of `worker_jobs`. */
  readonly localJobLoop: LocalJobLoop;
  readonly vectorIndex: CompactVectorIndex;
  readonly computeJobRunner: ComputeJobRunner;
  readonly aiRewrite: AiRewriteService;
  readonly ask: AskService;
  readonly contextPack: ContextPackService;
  readonly preferences: PreferencesService;
  readonly tag: TagService;
  readonly inboxFeed: InboxFeedService;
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
  /** Single server-wide transactional command execution pipeline. */
  readonly commandPipeline: CommandPipeline;
}

/**
 * The single composition input: one kernel plus the host-provided auth/data/transport seams.
 * Tests override `now`, `embeddingProvider`, the `*Transport` hooks and the SSRF fetch/DNS
 * resolvers instead of building a parallel container.
 */
export interface CreateInkadeServicesDeps {
  readonly kernel: InkadeDbKernel;
  readonly auth: InkadeAuth;
  readonly principalResolver?: PrincipalResolver | undefined;
  readonly sseHub: SseHub;
  readonly dataDir: string;
  /** Optional database path used to validate non-overlapping blob/sync staging roots. */
  readonly dbPath?: string | undefined;
  /** Optional sync staging root override (defaults to `INKADE_SYNC_STAGING_DIR` or `<dataDir>/sync-staging`). */
  readonly syncStagingDir?: string | undefined;
  /** Pre-resolved blob store config from the app composition root (avoids re-reading env). */
  readonly blobStoreConfig?: BlobStoreConfig | undefined;
  /** Single composition-root blob object store; defaults to the validated config's local/S3 store. */
  readonly blobStore?: BlobObjectStore | undefined;
  /** Read-only non-secret runtime topology exposed to unrestricted admins only. */
  readonly runtimeInfo?: WorkspaceRuntimeInfo | undefined;
  readonly defaultWorkspaceId: WorkspaceId;
  readonly localAutoAuth: boolean;
  readonly seedMode?: SeedMode | undefined;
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
  /** Optional network-free audio metadata/transcript seam for the blob processor registry. */
  readonly audioTranscriptHook?: AudioProcessorHook | undefined;
  /** Optional network-free image OCR extraction seam for the blob processor registry. */
  readonly imageOcrHook?: ImageOcrHook | undefined;
  /** Optional SSRF/fetch transport override for workspace AI image OCR requests. */
  readonly imageOcrTransport?: SafeFetchTestTransport | undefined;
  readonly pdfTransport?: PdfServiceTransport | undefined;
  readonly ingestTransport?: IngestServiceTransport | undefined;
  readonly briefingTransport?: BriefingServiceTransport | undefined;
  /** Draft upload lease granted to every attachment upload (defaults to 30 minutes). */
  readonly attachmentDraftLeaseTtlMs?: number | undefined;
  /** Injectable wall clock in epoch milliseconds (used by attachment leases and embed tickets). */
  readonly now?: (() => number) | undefined;
  /** App shutdown signal: parked job waiters and `/internal/worker/claim` long polls release. */
  readonly shutdownSignal?: AbortSignal | undefined;
  readonly memoryProfile?: ResolvedMemoryProfile | undefined;
  /** Explicit override taking precedence over `memoryProfile.vectorIndexBudgetBytes`. */
  readonly vectorIndexBudgetBytes?: number | undefined;
  /** Explicit override taking precedence over `memoryProfile.centroidCacheMaxEntries`. */
  readonly centroidCacheMaxEntries?: number | undefined;
  /** Explicit override taking precedence over `memoryProfile.maxConcurrentComputeTotal`. */
  readonly maxConcurrentComputeTotal?: number | undefined;
  /** Explicit override taking precedence over `memoryProfile.maxConcurrentBackgroundCompute`. */
  readonly maxConcurrentBackgroundCompute?: number | undefined;
  /** Explicit override taking precedence over `memoryProfile.reservedInteractiveComputeSlots`. */
  readonly reservedInteractiveComputeSlots?: number | undefined;
  readonly onDocumentChanged?: ((workspaceId: WorkspaceId, documentId: DocumentId) => void) | undefined;
}
