import { ExportService } from "../export-service.ts";
import { AiRewriteService } from "../ai-rewrite-service.ts";
import { TemplateService } from "../template-service.ts";
import { ShareService } from "../share-service.ts";
import { SavedViewService } from "../saved-view-service.ts";
import { WorkspaceStatsService } from "../workspace-stats-service.ts";
import { GraphService } from "../graph-service.ts";
import { PublicSiteService } from "../public-site-service.ts";
import { ClipperService } from "../clipper-service.ts";
import { PreferencesService } from "../preferences-service.ts";
import { TagService } from "../tag-service.ts";
import { InboxFeedService } from "../inbox-feed-service.ts";
import { CalendarService } from "../calendar-service.ts";
import { ViewQueryService } from "../view-query-service.ts";
import { AskService } from "../ask-service.ts";
import { ContextPackService } from "../context-pack-service.ts";
import type { CreateInkadeServicesDeps } from "./types.ts";
import type { CoreServices } from "./core.ts";
import {
  createEntityKernelServices,
  type EntityKernelServices,
} from "./entity-kernel.ts";

export interface FeatureServices extends EntityKernelServices {
  readonly exportService: ExportService;
  readonly aiRewrite: AiRewriteService;
  readonly template: TemplateService;
  readonly share: ShareService;
  readonly savedView: SavedViewService;
  readonly workspaceStats: WorkspaceStatsService;
  readonly graph: GraphService;
  readonly publicSite: PublicSiteService;
  readonly clipper: ClipperService;
  readonly preferences: PreferencesService;
  readonly tag: TagService;
  readonly inboxFeed: InboxFeedService;
  readonly calendar: CalendarService;
  readonly viewQuery: ViewQueryService;
  readonly ask: AskService;
  readonly contextPack: ContextPackService;
}

function createContentFeatures(
  deps: CreateInkadeServicesDeps,
  core: CoreServices,
) {
  const {
    audit,
    outline,
    document,
    attachment,
  } = core;
  const exportService = new ExportService(
    deps.repos.document,
    deps.repos.outline,
    deps.repos.space,
    deps.repos.entityProperty,
    document,
    deps.repos.entityAttachment,
    deps.repos.attachment,
    audit,
    attachment,
  );
  const aiRewrite = new AiRewriteService(
    { aiConfigRepo: deps.repos.aiConfig, documentRepo: deps.repos.document, spaceRepo: deps.repos.space },
    audit,
    deps.aiRewriteTransport,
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
    deps.repos.entityProperty,
    deps.repos.document,
    deps.repos.outline,
    deps.sseHub,
    deps.repos.attachment,
  );
  const savedView = new SavedViewService({
    tx: deps.repos.tx,
    savedViewRepo: deps.repos.savedView,
    spaceRepo: deps.repos.space,
    sseHub: deps.sseHub,
    auditService: audit,
  });
  const workspaceStats = new WorkspaceStatsService({
    documentRepo: deps.repos.document,
    threadBindingRepo: deps.repos.threadBinding,
    briefingRepo: deps.repos.briefing,
    storageStatsRepo: deps.repos.storageStats,
    spaceRepo: deps.repos.space,
  });
  const graph = new GraphService({
    documentRepo: deps.repos.document,
    outlineRepo: deps.repos.outline,
    entityLinkRepo: deps.repos.entityLink,
    taskRepo: deps.repos.task,
    projectRepo: deps.repos.project,
    entityTagRepo: deps.repos.entityTag,
    spaceRepo: deps.repos.space,
    searchFtsRepo: deps.repos.searchFts,
    ragIndexRepo: deps.repos.ragIndex,
  });
  return { exportService, aiRewrite, template, share, savedView, workspaceStats, graph };
}

function createIntegrationFeatures(
  deps: CreateInkadeServicesDeps,
  core: CoreServices,
) {
  const { audit, document, attachment, semanticSearch } = core;
  const publicSite = new PublicSiteService({
    spaceRepo: deps.repos.space,
    publicSiteRepo: deps.repos.publicSite,
    entityPropertyRepo: deps.repos.entityProperty,
    workspaceRepo: deps.repos.workspace,
    savedViewRepo: deps.repos.savedView,
    documentRepo: deps.repos.document,
    outlineRepo: deps.repos.outline,
    entityLinkRepo: deps.repos.entityLink,
    attachmentRepo: deps.repos.attachment,
  });
  const clipper = new ClipperService({
    spaceRepo: deps.repos.space,
    documentRepo: deps.repos.document,
    entityCommentRepo: deps.repos.entityComment,
    threadBindingRepo: deps.repos.threadBinding,
    logger: deps.logger,
    documentService: document,
    attachmentService: attachment,
    resolveDns: deps.clipperResolveDns,
    fetchFn: deps.clipperFetch,
  });
  const preferences = new PreferencesService(deps.repos.preferences, deps.sseHub);
  const tag = new TagService({
    tx: deps.repos.tx,
    tagRepo: deps.repos.tag,
    entityTagRepo: deps.repos.entityTag,
    entityPropertyRepo: deps.repos.entityProperty,
    spaceRepo: deps.repos.space,
    documentRepo: deps.repos.document,
    taskRepo: deps.repos.task,
    projectRepo: deps.repos.project,
    outlineRepo: deps.repos.outline,
    sseHub: deps.sseHub,
    auditService: audit,
    onDocumentChanged: core.notifyDocumentChanged,
  });
  const inboxFeed = new InboxFeedService(
    deps.repos.space,
    deps.repos.document,
    deps.repos.threadBinding,
    deps.repos.entityComment,
    deps.repos.task,
    deps.repos.entityTag,
    deps.repos.outline,
    deps.repos.project,
  );
  const calendar = new CalendarService({
    calendarRepo: deps.repos.calendar,
    spaceRepo: deps.repos.space,
    taskRepo: deps.repos.task,
    sseHub: deps.sseHub,
    fetchFn: deps.calendarFetch ?? deps.clipperFetch,
    resolveDns: deps.calendarResolveDns ?? deps.clipperResolveDns,
  });
  const viewQuery = new ViewQueryService({
    documentRepo: deps.repos.document,
    taskRepo: deps.repos.task,
    projectRepo: deps.repos.project,
    workflowStateRepo: deps.repos.workflowState,
    entityCommentRepo: deps.repos.entityComment,
    entityLinkRepo: deps.repos.entityLink,
    entityPropertyRepo: deps.repos.entityProperty,
    entityTagRepo: deps.repos.entityTag,
    spaceRepo: deps.repos.space,
  });
  const ask = new AskService(
    {
      aiConfigRepo: deps.repos.aiConfig,
      documentRepo: deps.repos.document,
      spaceRepo: deps.repos.space,
      savedViewRepo: deps.repos.savedView,
      semanticSearch,
      viewQuery,
      taskRepo: deps.repos.task,
      projectRepo: deps.repos.project,
      entityCommentRepo: deps.repos.entityComment,
      entityTagRepo: deps.repos.entityTag,
    },
    audit,
    deps.askTransport ?? deps.aiRewriteTransport,
  );
  const contextPack = new ContextPackService(
    {
      contextPackRepo: deps.repos.contextPack,
      documentRepo: deps.repos.document,
      outlineRepo: deps.repos.outline,
      entityLinkRepo: deps.repos.entityLink,
      savedViewRepo: deps.repos.savedView,
      spaceRepo: deps.repos.space,
      workspaceRepo: deps.repos.workspace,
      tokenRuleRepo: deps.repos.tokenRule,
      auditRepo: deps.repos.audit,
      viewQuery,
      taskRepo: deps.repos.task,
      projectRepo: deps.repos.project,
      entityCommentRepo: deps.repos.entityComment,
      entityTagRepo: deps.repos.entityTag,
    },
    deps.sseHub,
    audit,
  );

  return {
    publicSite,
    clipper,
    preferences,
    tag,
    inboxFeed,
    calendar,
    viewQuery,
    ask,
    contextPack,
  };
}

export function createFeatureServices(
  deps: CreateInkadeServicesDeps,
  core: CoreServices,
): FeatureServices {
  const entityKernel = createEntityKernelServices(deps, core);
  const content = createContentFeatures(deps, core);
  return { ...entityKernel, ...content, ...createIntegrationFeatures(deps, core) };
}
