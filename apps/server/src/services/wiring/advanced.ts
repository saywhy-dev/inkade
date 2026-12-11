import { ArtifactService, resolveSandboxRuntimeConfig } from "../artifact-service.ts";
import { ImportService } from "../import-service.ts";
import { PdfService } from "../pdf-service.ts";
import { IngestService } from "../ingest-service.ts";
import { BriefingService } from "../briefing-service.ts";
import { ViewerContextStore } from "../viewer-context-store.ts";
import { WorkspaceHealthService } from "../workspace-health-service.ts";
import { WorkspaceSaasService } from "../workspace-saas-service.ts";
import {
  resolveOrCreateServerInstanceId,
  SyncBlobStore,
  SyncChecksumsService,
  SyncPullService,
  SyncPushService,
} from "../sync/index.ts";
import { IdempotencyService } from "../idempotency-service.ts";
import type { CreateInkadeServicesDeps } from "./types.ts";
import type { CoreServices } from "./core.ts";
import type { FeatureServices } from "./features.ts";

export interface AdvancedServices {
  readonly importHub: ImportService;
  readonly pdf: PdfService;
  readonly ingest: IngestService;
  readonly briefing: BriefingService;
  readonly viewerContext: ViewerContextStore;
  readonly artifact: ArtifactService;
  readonly workspaceHealth: WorkspaceHealthService;
  readonly workspaceSaas: WorkspaceSaasService;
  readonly serverInstanceId: string;
  readonly syncBlobStore: SyncBlobStore;
  readonly syncPush: SyncPushService;
  readonly syncPull: SyncPullService;
  readonly syncChecksums: SyncChecksumsService;
  readonly idempotency: IdempotencyService;
}

function createPipelineServices(
  deps: CreateInkadeServicesDeps,
  core: CoreServices,
  features: FeatureServices,
) {
  const {
    audit,
    semanticSearch,
    notifyDocumentChanged,
    outline,
    document,
    attachment,
    threadBinding,
  } = core;
  const { aiRewrite, highlight, contextPack, viewQuery } = features;
  const importHub = new ImportService({
    documentRepo: deps.repos.document,
    revisionLinkRepo: deps.repos.revisionLink,
    spaceRepo: deps.repos.space,
    propertySchemaRepo: deps.repos.propertySchema,
    documentService: document,
    outlineRepo: deps.repos.outline,
    attachmentService: attachment,
    auditService: audit,
    sseHub: deps.sseHub,
    tx: deps.repos.tx,
    onDocumentChanged: notifyDocumentChanged,
    restoreImportedDocumentCreatedAt: deps.restoreImportedDocumentCreatedAt,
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

  return { importHub, pdf, ingest, briefing, viewerContext, artifact };
}

function createInfrastructureServices(deps: CreateInkadeServicesDeps, core: CoreServices) {
  const { document, outline, audit } = core;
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
    tagRepo: deps.repos.tag,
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

  return { workspaceHealth, workspaceSaas, serverInstanceId, syncBlobStore, syncPush, syncPull, syncChecksums, idempotency };
}

export function createAdvancedServices(
  deps: CreateInkadeServicesDeps,
  core: CoreServices,
  features: FeatureServices,
): AdvancedServices {
  return { ...createPipelineServices(deps, core, features), ...createInfrastructureServices(deps, core) };
}
