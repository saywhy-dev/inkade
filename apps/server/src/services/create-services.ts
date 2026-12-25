import { join } from "node:path";
import type { DocumentId, WorkspaceId } from "@inkade/core";
import { createCommandPipeline } from "../application/command-pipeline.ts";
import { PrincipalResolver } from "../auth/principal-resolver.ts";
import { AiRewriteService } from "./ai-rewrite-service.ts";
import { ArtifactService, resolveSandboxRuntimeConfig } from "./artifact-service.ts";
import { AskService } from "./ask-service.ts";
import { AttachmentService } from "./attachment-service.ts";
import { AuditRollbackService } from "./audit-rollback-service.ts";
import {
  createBlobObjectStoreFromConfig,
  resolveBlobStoreConfigFromEnv,
  resolveBlobStorePathsFromEnv,
  type BlobStorePaths,
} from "./blob/blob-store-config.ts";
import type { BlobObjectStore } from "./blob/object-store.ts";
import { AuditService } from "./audit-service.ts";
import { createBlobProcessorRegistry } from "./blob/processor-registry.ts";
import { BootstrapService } from "./bootstrap-service.ts";
import { BriefingService } from "./briefing-service.ts";
import { CalendarService } from "./calendar-service.ts";
import { ClipperService } from "./clipper-service.ts";
import { ContextPackService } from "./context-pack-service.ts";
import { DocumentService } from "./document-service.ts";
import { EntityCommentService } from "./entity-comment-service.ts";
import { EntityLinkService } from "./entity-link-service.ts";
import { EntityPropertySchemaService } from "./entity-property-schema-service.ts";
import { ExportService } from "./export-service.ts";
import { FtsIndexJobRunner } from "./fts-index-job-runner.ts";
import { GraphService } from "./graph-service.ts";
import { GuidanceService } from "./guidance-service.ts";
import { IdempotencyService } from "./idempotency-service.ts";
import { ImportService } from "./import-service.ts";
import { IngestService } from "./ingest-service.ts";
import { InboxFeedService } from "./inbox-feed-service.ts";
import { ComputeJobRunner } from "./compute/compute-job-runner.ts";
import { MigrationTargetService } from "./migration-target-service.ts";
import { createObjectCommands } from "./object/commands.ts";
import { ObjectService } from "./object/object-service.ts";
import { ObjectTypeService } from "./object/object-type-service.ts";
import { CompactVectorIndex } from "./semantic/compact-vector-index.ts";
import { OutlineService } from "./outline-service.ts";
import { PdfService } from "./pdf-service.ts";
import { PreferencesService } from "./preferences-service.ts";
import { ProjectService } from "./project-service.ts";
import { PublicSiteService } from "./public-site-service.ts";
import { SavedViewService } from "./saved-view-service.ts";
import { ScopeRuleService } from "./scope-rule-service.ts";
import { SearchService } from "./search-service.ts";
import { SemanticSearchService } from "./semantic-search-service.ts";
import { ShareService } from "./share-service.ts";
import { SpaceService } from "./space-service.ts";
import {
  resolveOrCreateServerInstanceId,
  SyncBlobStore,
  SyncChecksumsService,
  SyncPullService,
  SyncPushService,
} from "./sync/index.ts";
import { TagService } from "./tag-service.ts";
import { TaskService } from "./task-service.ts";
import { TemplateService } from "./template-service.ts";
import { ThreadBindingService } from "./thread-binding-service.ts";
import { TokenService } from "./token-service.ts";
import { ViewQueryService } from "./view-query-service.ts";
import { ViewerContextStore } from "./viewer-context-store.ts";
import { WakeService } from "./wake-service.ts";
import { createJobActivityNotifier } from "./worker/job-notifier.ts";
import { LocalJobLoop } from "./worker/local-job-loop.ts";
import { toPdfExtractionTaskResult } from "./worker/task-executors.ts";
import { WorkflowStateService } from "./workflow-state-service.ts";
import { WorkspaceHealthService } from "./workspace-health-service.ts";
import { WorkspaceSaasService } from "./workspace-saas-service.ts";
import { WorkspaceStatsService } from "./workspace-stats-service.ts";
import { createCommentMentionWakeBridge, createTaskWakeEventBridge } from "./wake/bridges.ts";
import type { CreateInkadeServicesDeps, InkadeServices } from "./service-contracts.ts";

export type { CreateInkadeServicesDeps, InkadeServices } from "./service-contracts.ts";

/** Content/indexing services: the audit/embedding spine plus every prose-tree writer it feeds. */
type ResolvedServicesDeps = CreateInkadeServicesDeps & {
  readonly blobStore: BlobObjectStore;
  readonly blobStorePaths: BlobStorePaths;
};

function resolveServicesBlobStore(deps: CreateInkadeServicesDeps): {
  readonly blobStore: BlobObjectStore;
  readonly paths: BlobStorePaths;
} {
  const pathInput = {
    env: process.env,
    dataDir: deps.dataDir,
    dbPath: deps.dbPath ?? join(deps.dataDir, "inkade.db"),
    ...(deps.syncStagingDir !== undefined ? { syncStagingDir: deps.syncStagingDir } : {}),
  };
  if (deps.blobStoreConfig !== undefined) {
    return {
      blobStore: deps.blobStore ?? createBlobObjectStoreFromConfig(deps.blobStoreConfig),
      paths: deps.blobStoreConfig.paths,
    };
  }
  if (deps.blobStore !== undefined) {
    return { blobStore: deps.blobStore, paths: resolveBlobStorePathsFromEnv(pathInput) };
  }
  const config = resolveBlobStoreConfigFromEnv(pathInput);
  return { blobStore: createBlobObjectStoreFromConfig(config), paths: config.paths };
}

function createCoreServices(deps: ResolvedServicesDeps) {
  const { kernel, sseHub } = deps;
  const blobStore = deps.blobStore;
  const audit = new AuditService(kernel);
  const vectorIndexBudgetBytes =
    deps.vectorIndexBudgetBytes ?? deps.memoryProfile?.vectorIndexBudgetBytes;
  const centroidCacheMaxEntries =
    deps.centroidCacheMaxEntries ?? deps.memoryProfile?.centroidCacheMaxEntries;
  const maxConcurrentComputeTotal =
    deps.maxConcurrentComputeTotal ?? deps.memoryProfile?.maxConcurrentComputeTotal;
  const maxConcurrentBackgroundCompute =
    deps.maxConcurrentBackgroundCompute ?? deps.memoryProfile?.maxConcurrentBackgroundCompute;
  const reservedInteractiveComputeSlots =
    deps.reservedInteractiveComputeSlots ?? deps.memoryProfile?.reservedInteractiveComputeSlots;
  const vectorIndex = new CompactVectorIndex(
    vectorIndexBudgetBytes !== undefined ? { maxBudgetBytes: vectorIndexBudgetBytes } : undefined,
  );
  const computeJobRunner = new ComputeJobRunner({
    dataDir: deps.dataDir,
    logger: deps.logger,
    ...(maxConcurrentComputeTotal !== undefined ? { maxConcurrentComputeTotal } : {}),
    ...(reservedInteractiveComputeSlots !== undefined ? { reservedInteractiveComputeSlots } : {}),
  });
  const jobNotifier = createJobActivityNotifier({
    tx: kernel.tx,
    ...(deps.shutdownSignal !== undefined ? { shutdownSignal: deps.shutdownSignal } : {}),
    ...(deps.logger !== undefined ? { logger: deps.logger } : {}),
  });
  const ftsIndexJobRunner = new FtsIndexJobRunner({
    kernel,
    computeJobRunner,
    logger: deps.logger,
  });
  const semanticSearch = new SemanticSearchService(kernel, {
    embeddingProvider: deps.embeddingProvider,
    fetchFn: deps.embeddingFetch,
    auditService: audit,
    logger: deps.logger,
    vectorIndex,
    ...(vectorIndexBudgetBytes !== undefined ? { vectorIndexBudgetBytes } : {}),
    ...(centroidCacheMaxEntries !== undefined ? { centroidCacheMaxEntries } : {}),
    computeJobRunner,
  });
  const documentChangedListeners: Array<
    (workspaceId: WorkspaceId, documentId: DocumentId) => void
  > = [
    () => {
      ftsIndexJobRunner.notifyJobsEnqueued();
      // Wakes a parked `/internal/worker/claim` long poll; deferred to after-commit when enqueued
      // inside a transaction so a worker cannot claim a row `COMMIT` has not made visible yet.
      jobNotifier.notifyJobAvailable("fts_tokenize");
    },
    (workspaceId, documentId) => {
      semanticSearch.scheduleIndexDocument(workspaceId, documentId);
    },
  ];
  const notifyDocumentChanged = (workspaceId: WorkspaceId, documentId: DocumentId): void => {
    for (const listener of documentChangedListeners) {
      listener(workspaceId, documentId);
    }
    deps.onDocumentChanged?.(workspaceId, documentId);
  };
  const clock = deps.now;
  const commandPipeline = createCommandPipeline({
    kernel,
    sseHub,
    logger: deps.logger,
    auditService: audit,
    onDocumentChanged: notifyDocumentChanged,
    ...(clock !== undefined ? { now: () => new Date(clock()) } : {}),
  });
  const wake = new WakeService(kernel, sseHub);
  const space = new SpaceService(kernel, sseHub);
  const outline = new OutlineService(kernel, sseHub, {
    auditService: audit,
    onDocumentChanged: notifyDocumentChanged,
    onOutlineWriteWake: async (principal, doc, ctx) => {
      await wake.claimUnownedForDocumentWrite(principal, doc.id, ctx);
    },
  });
  const blobProcessors = createBlobProcessorRegistry({
    kernel,
    commandPipeline,
    logger: deps.logger,
    extractPdfViaRunner: (bytes, opts) => computeJobRunner.extractPdf(bytes, opts),
    ...(deps.audioTranscriptHook !== undefined
      ? { audioHook: deps.audioTranscriptHook }
      : {}),
    ...(deps.imageOcrHook !== undefined ? { imageOcrHook: deps.imageOcrHook } : {}),
    ...(deps.imageOcrTransport !== undefined
      ? { imageOcrTransport: deps.imageOcrTransport }
      : {}),
  });
  documentChangedListeners.push((workspaceId, documentId) => {
    blobProcessors.scheduleSyncDocumentAttachmentFts(workspaceId, documentId);
  });
  // `embedded` mode consumes `worker_jobs` in-process; the remote dispatcher (S2-3) reuses the
  // same specs/executors/committers through `inkade-worker` + `JobQueuePort`.
  const localJobLoop = new LocalJobLoop({
    kernel,
    notifier: jobNotifier,
    blobStore: deps.blobStore,
    pdfExtract: async (bytes, opts) =>
      toPdfExtractionTaskResult(await computeJobRunner.extractPdf(bytes, opts)),
    ...(maxConcurrentBackgroundCompute !== undefined ? { maxConcurrentBackgroundCompute } : {}),
    ...(deps.logger !== undefined ? { logger: deps.logger } : {}),
    commitSink: { sseHub, onDocumentChanged: notifyDocumentChanged },
    ...(deps.now !== undefined ? { now: deps.now } : {}),
  });
  const attachment = new AttachmentService({
    kernel,
    blobStorageDir: deps.dataDir,
    blobStore,
    sseHub,
    auditService: audit,
    blobProcessors,
    logger: deps.logger,
    ...(deps.attachmentDraftLeaseTtlMs !== undefined
      ? { draftLeaseTtlMs: deps.attachmentDraftLeaseTtlMs }
      : {}),
    ...(clock !== undefined ? { now: () => new Date(clock()).toISOString() } : {}),
  });
  const document = new DocumentService(
    kernel,
    sseHub,
    notifyDocumentChanged,
    audit,
    (principal, documentId, targetRevisionId, changeSummary, options) =>
      outline.restoreRevisionSnapshot(principal, documentId, targetRevisionId, changeSummary, options),
    wake,
    {
      vectorIndex,
      removeIndexedDocument: (workspaceId, documentId) =>
        semanticSearch.removeDocument(workspaceId, documentId),
      deleteAttachmentBlobs: (keys) => attachment.deleteBlobsByStorageKeys(keys),
    },
    (principal, input, ctx) => outline.createNode(principal, input, ctx),
    computeJobRunner,
  );
  const auditRollback = new AuditRollbackService({
    kernel,
    auditService: audit,
    documentService: document,
    outlineService: outline,
    sseHub,
    onDocumentChanged: notifyDocumentChanged,
    commandPipeline,
  });
  const bootstrap = new BootstrapService({
    kernel,
    auth: deps.auth,
    defaultWorkspaceId: deps.defaultWorkspaceId,
    localAutoAuth: deps.localAutoAuth,
    allowSignup: deps.allowSignup,
    seedMode: deps.seedMode,
  });
  return {
    audit,
    vectorIndex,
    computeJobRunner,
    jobNotifier,
    localJobLoop,
    ftsIndexJobRunner,
    semanticSearch,
    notifyDocumentChanged,
    commandPipeline,
    wake,
    space,
    outline,
    attachment,
    blobProcessors,
    document,
    auditRollback,
    bootstrap,
    threadBinding: new ThreadBindingService(kernel, sseHub, audit, wake),
    search: new SearchService(kernel),
    token: new TokenService(kernel, sseHub),
    scopeRule: new ScopeRuleService(kernel),
  };
}

type CoreServices = ReturnType<typeof createCoreServices>;

/** Entity-kernel services: the polymorphic object store's project/task/comment/link/schema owners. */
function createEntityServices(
  deps: CreateInkadeServicesDeps,
  core: CoreServices,
) {
  const { kernel, sseHub } = deps;
  const { audit, wake } = core;
  const objectTypes = new ObjectTypeService({ kernel });
  const objects = new ObjectService({ kernel });
  const objectCommands = createObjectCommands(objectTypes, objects);
  return {
    project: new ProjectService({ kernel, sseHub, auditService: audit }),
    workflowState: new WorkflowStateService({ kernel }),
    task: new TaskService({
      kernel,
      sseHub,
      auditService: audit,
      onWakeEvent: createTaskWakeEventBridge(wake),
    }),
    entityComment: new EntityCommentService({
      kernel,
      sseHub,
      auditService: audit,
      onCommentMentionWake: createCommentMentionWakeBridge(wake),
    }),
    entityLink: new EntityLinkService({ kernel, sseHub, auditService: audit }),
    entityPropertySchema: new EntityPropertySchemaService({ kernel, sseHub, auditService: audit }),
    objectTypes,
    objects,
    objectCommands,
    guidance: new GuidanceService({ kernel }),
  };
}

type EntityServices = ReturnType<typeof createEntityServices>;

function resolveExportDbPath(
  kernel: CreateInkadeServicesDeps["kernel"],
  configuredDbPath: string | undefined,
): string | undefined {
  const sqliteFilename = kernel.sqlite?.filename;
  if (
    sqliteFilename === ":memory:" ||
    sqliteFilename === "" ||
    sqliteFilename?.startsWith("file::memory:")
  ) {
    return sqliteFilename || ":memory:";
  }
  if (typeof sqliteFilename === "string" && sqliteFilename.length > 0) {
    return sqliteFilename;
  }
  return configuredDbPath;
}

/** Read/export/AI features that need the prose-tree writers but not the sync pipeline. */
function createContentServices(deps: CreateInkadeServicesDeps, core: CoreServices) {
  const { kernel, sseHub } = deps;
  const { audit, computeJobRunner, document, outline, attachment, notifyDocumentChanged, semanticSearch } = core;
  const viewQuery = new ViewQueryService({ kernel });
  return {
    viewQuery,
    export: new ExportService(kernel, document, audit, attachment, {
      computeJobRunner,
      dataDir: deps.dataDir,
      dbPath: resolveExportDbPath(kernel, deps.dbPath),
    }),
    aiRewrite: new AiRewriteService(kernel, audit, deps.aiRewriteTransport),
    template: new TemplateService(kernel, sseHub, document, outline, audit),
    share: new ShareService(kernel, sseHub),
    savedView: new SavedViewService({ kernel, sseHub, auditService: audit }),
    workspaceStats: new WorkspaceStatsService(kernel, deps.runtimeInfo),
    graph: new GraphService({ kernel, semanticSearch }),
    publicSite: new PublicSiteService(kernel),
    clipper: new ClipperService({
      kernel,
      documentService: document,
      attachmentService: attachment,
      logger: deps.logger,
      resolveDns: deps.clipperResolveDns,
      fetchFn: deps.clipperFetch,
    }),
    preferences: new PreferencesService(kernel, sseHub),
    tag: new TagService({
      kernel,
      sseHub,
      auditService: audit,
      onDocumentChanged: notifyDocumentChanged,
    }),
    inboxFeed: new InboxFeedService(kernel),
    calendar: new CalendarService({
      kernel,
      sseHub,
      commandPipeline: core.commandPipeline,
      fetchFn: deps.calendarFetch ?? deps.clipperFetch,
      resolveDns: deps.calendarResolveDns ?? deps.clipperResolveDns,
    }),
    ask: new AskService(
      { kernel, semanticSearch, viewQuery, logger: deps.logger },
      audit,
      deps.askTransport ?? deps.aiRewriteTransport,
    ),
    contextPack: new ContextPackService({ kernel, viewQuery }, sseHub, audit),
  };
}

type ContentServices = ReturnType<typeof createContentServices>;

/** Import/PDF/ingest/briefing/artifact plus the Sync V2 + idempotency pipeline. */
function createPipelineServices(
  deps: ResolvedServicesDeps,
  core: CoreServices,
  entities: EntityServices,
  content: ContentServices,
) {
  const { kernel, sseHub, logger } = deps;
  const { audit, commandPipeline, blobProcessors, document, outline, attachment, semanticSearch, computeJobRunner, threadBinding, notifyDocumentChanged } = core;
  const { task, project, workflowState, entityLink, entityComment, objects, objectTypes } = entities;
  const { aiRewrite, viewQuery, contextPack } = content;
  const principalResolver = deps.principalResolver ?? new PrincipalResolver({ kernel });
  const serverInstanceId = resolveOrCreateServerInstanceId(deps.dataDir);
  const syncBlobStore = new SyncBlobStore({
    dataDir: deps.dataDir,
    stagingDir: deps.blobStorePaths.syncStagingDir,
  });
  return {
    principalResolver,
    serverInstanceId,
    syncBlobStore,
    importHub: new ImportService({
      kernel,
      documentService: document,
      attachmentService: attachment,
      auditService: audit,
      sseHub,
      commandPipeline,
      computeJobRunner,
      onDocumentChanged: notifyDocumentChanged,
    }),
    pdf: new PdfService(
      {
        kernel,
        attachmentService: attachment,
        documentService: document,
        outlineService: outline,
        sseHub,
        commandPipeline,
        jobNotifier: core.jobNotifier,
        onDocumentChanged: notifyDocumentChanged,
      },
      deps.pdfTransport,
    ),
    ingest: new IngestService(
      {
        kernel,
        documentService: document,
        outlineService: outline,
        attachmentService: attachment,
        aiRewriteService: aiRewrite,
        auditService: audit,
        sseHub,
        commandPipeline,
        blobProcessors,
        onDocumentChanged: notifyDocumentChanged,
      },
      deps.ingestTransport,
    ),
    briefing: new BriefingService(
      {
        kernel,
        principalResolver,
        documentService: document,
        outlineService: outline,
        contextPackService: contextPack,
        semanticSearch,
        threadBindingService: threadBinding,
        auditService: audit,
        sseHub,
        commandPipeline,
        logger,
        onDocumentChanged: notifyDocumentChanged,
      },
      deps.briefingTransport,
    ),
    viewerContext: new ViewerContextStore({ kernel }),
    artifact: new ArtifactService(kernel, {
      sseHub,
      runtimeConfig: deps.sandboxRuntimeConfig ?? resolveSandboxRuntimeConfig(),
      viewQueryService: viewQuery,
      attachmentService: attachment,
      entityCommentService: entityComment,
      documentService: document,
      auditService: audit,
      wakeService: core.wake,
    }),
    workspaceHealth: new WorkspaceHealthService({ documentService: document, kernel, auditService: audit }),
    workspaceSaas: new WorkspaceSaasService({ kernel, sseHub }),
    migrationTarget: new MigrationTargetService(kernel),
    syncPush: new SyncPushService({
      kernel,
      sseHub,
      commandPipeline,
      documentService: document,
      outlineService: outline,
      taskService: task,
      projectService: project,
      workflowStateService: workflowState,
      entityCommentService: entityComment,
      entityLinkService: entityLink,
      objectService: objects,
      objectTypeService: objectTypes,
      threadBindingService: threadBinding,
      blobReader: syncBlobStore,
      computeJobRunner,
      logger,
      onDocumentChanged: notifyDocumentChanged,
    }),
    syncPull: new SyncPullService({ kernel, getServerInstanceId: () => serverInstanceId }),
    syncChecksums: new SyncChecksumsService({ kernel }),
    idempotency: new IdempotencyService(kernel, { logger }),
  };
}

/** Builds the full server service graph over one shared SQLite kernel. */
export function createInkadeServices(deps: CreateInkadeServicesDeps): InkadeServices {
  const resolvedBlob = resolveServicesBlobStore(deps);
  const resolvedDeps: ResolvedServicesDeps = {
    ...deps,
    blobStore: resolvedBlob.blobStore,
    blobStorePaths: resolvedBlob.paths,
  };
  const core = createCoreServices(resolvedDeps);
  const entities = createEntityServices(resolvedDeps, core);
  const content = createContentServices(resolvedDeps, core);
  const pipeline = createPipelineServices(resolvedDeps, core, entities, content);
  return { ...core, ...entities, ...content, ...pipeline };
}
