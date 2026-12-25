import { createInkadeServices as createBaseInkadeServices } from "./create-services.ts";
import { ExportService } from "./export-service.ts";
import type { CreateInkadeServicesDeps, InkadeServices } from "./service-contracts.ts";

export type { InkadeServices, CreateInkadeServicesDeps } from "./service-contracts.ts";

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

/**
 * Facade for the server service container. Wraps `createBaseInkadeServices` to wire `ExportService`
 * with `computeJobRunner`, `dataDir`, and the authoritative SQLite `dbPath` for WAL snapshots.
 */
export function createInkadeServices(deps: CreateInkadeServicesDeps): InkadeServices {
  const base = createBaseInkadeServices(deps);
  return {
    ...base,
    export: new ExportService(deps.kernel, base.document, base.audit, base.attachment, {
      computeJobRunner: base.computeJobRunner,
      dataDir: deps.dataDir,
      dbPath: resolveExportDbPath(deps.kernel, deps.dbPath),
    }),
  };
}

export { AiRewriteService } from "./ai-rewrite-service.ts";
export { ArtifactService, resolveSandboxRuntimeConfig } from "./artifact-service.ts";
export { AskService } from "./ask-service.ts";
export { AttachmentService } from "./attachment-service.ts";
export { AuditRollbackService } from "./audit-rollback-service.ts";
export { AuditService } from "./audit-service.ts";
export { BootstrapService } from "./bootstrap-service.ts";
export { BriefingService } from "./briefing-service.ts";
export { MigrationTargetService } from "./migration-target-service.ts";
export { CalendarService } from "./calendar-service.ts";
export { ClipperService } from "./clipper-service.ts";
export { ContextPackService } from "./context-pack-service.ts";
export { DocumentService } from "./document-service.ts";
export { EntityCommentService } from "./entity-comment-service.ts";
export { EntityLinkService } from "./entity-link-service.ts";
export { EntityPropertySchemaService } from "./entity-property-schema-service.ts";
export { ExportService } from "./export-service.ts";
export { GraphService } from "./graph-service.ts";
export { GuidanceService } from "./guidance-service.ts";
export { ImportService } from "./import-service.ts";
export { IngestService } from "./ingest-service.ts";
export { CompactVectorIndex } from "./semantic/compact-vector-index.ts";
export { OutlineService } from "./outline-service.ts";
export { PdfService } from "./pdf-service.ts";
export { PreferencesService } from "./preferences-service.ts";
export { ProjectService } from "./project-service.ts";
export { PublicSiteService } from "./public-site-service.ts";
export { SavedViewService } from "./saved-view-service.ts";
export { ScopeRuleService } from "./scope-rule-service.ts";
export { SearchService } from "./search-service.ts";
export { SemanticSearchService } from "./semantic-search-service.ts";
export { ShareService } from "./share-service.ts";
export { SpaceService } from "./space-service.ts";
export { TagService } from "./tag-service.ts";
export { InboxFeedService } from "./inbox-feed-service.ts";
export {
  SyncBlobStore,
  SyncChecksumsService,
  SyncPullService,
  SyncPushService,
} from "./sync/index.ts";
export { TaskService } from "./task-service.ts";
export { TemplateService } from "./template-service.ts";
export { ThreadBindingService } from "./thread-binding-service.ts";
export { TokenService } from "./token-service.ts";
export { ViewQueryService } from "./view-query-service.ts";
export { ViewerContextStore } from "./viewer-context-store.ts";
export { WakeService } from "./wake-service.ts";
export { WorkflowStateService } from "./workflow-state-service.ts";
export { WorkspaceHealthService } from "./workspace-health-service.ts";
export { WorkspaceSaasService } from "./workspace-saas-service.ts";
export { WorkspaceStatsService } from "./workspace-stats-service.ts";
export type { BriefingServiceTransport } from "./briefing-service.ts";
export type { BridgeRequestContext } from "../application/execution-context.ts";
export type { EnqueueWakeInput } from "./wake-service.ts";
