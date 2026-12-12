import type { InkadeServices, CreateInkadeServicesDeps } from "./types.ts";
import { createCoreServices } from "./core.ts";
import { createFeatureServices } from "./features.ts";
import { createAdvancedServices } from "./advanced.ts";
import { MigrationTargetService } from "../migration-target-service.ts";

export function createInkadeServices(deps: CreateInkadeServicesDeps): InkadeServices {
  const core = createCoreServices(deps);
  const features = createFeatureServices(deps, core);
  const advanced = createAdvancedServices(deps, core, features);

  return {
    idempotency: advanced.idempotency,
    artifact: advanced.artifact,
    space: core.space,
    document: core.document,
    outline: core.outline,
    threadBinding: core.threadBinding,
    wake: core.wake,
    viewerContext: advanced.viewerContext,
    search: core.search,
    token: core.token,
    scopeRule: core.scopeRule,
    attachment: core.attachment,
    export: features.exportService,
    audit: core.audit,
    auditRollback: core.auditRollback,
    bootstrap: core.bootstrap,
    migrationTarget: new MigrationTargetService({ repos: deps.repos }),
    project: features.project,
    workflowState: features.workflowState,
    entityComment: features.entityComment,
    entityLink: features.entityLink,
    entityPropertySchema: features.entityPropertySchema,
    guidance: features.guidance,
    template: features.template,
    share: features.share,
    savedView: features.savedView,
    workspaceStats: features.workspaceStats,
    graph: features.graph,
    clipper: features.clipper,
    semanticSearch: core.semanticSearch,
    oramaIndex: core.oramaIndex,
    aiRewrite: features.aiRewrite,
    ask: features.ask,
    contextPack: features.contextPack,
    preferences: features.preferences,
    tag: features.tag,
    inboxFeed: features.inboxFeed,
    task: features.task,
    calendar: features.calendar,
    viewQuery: features.viewQuery,
    importHub: advanced.importHub,
    pdf: advanced.pdf,
    ingest: advanced.ingest,
    briefing: advanced.briefing,
    publicSite: features.publicSite,
    workspaceHealth: advanced.workspaceHealth,
    workspaceSaas: advanced.workspaceSaas,
    serverInstanceId: advanced.serverInstanceId,
    syncBlobStore: advanced.syncBlobStore,
    syncPush: advanced.syncPush,
    syncPull: advanced.syncPull,
    syncChecksums: advanced.syncChecksums,
    publishRestSyncPoke: core.publishRestSyncPoke,
  };
}
