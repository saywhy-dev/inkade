import { ExportService } from "../export-service.ts";
import { AiRewriteService } from "../ai-rewrite-service.ts";
import { HighlightService } from "../highlight-service.ts";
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
import { TaskService } from "../task-service.ts";
import { CalendarService } from "../calendar-service.ts";
import { ViewQueryService } from "../view-query-service.ts";
import { AskService } from "../ask-service.ts";
import { ContextPackService } from "../context-pack-service.ts";
import type { CreateInkadeServicesDeps } from "./types.ts";
import type { CoreServices } from "./core.ts";

export interface FeatureServices {
  readonly exportService: ExportService;
  readonly aiRewrite: AiRewriteService;
  readonly highlight: HighlightService;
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
  readonly task: TaskService;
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
    wake,
    outline,
    document,
    attachment,
  } = core;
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
    { aiConfigRepo: deps.repos.aiConfig, documentRepo: deps.repos.document, spaceRepo: deps.repos.space },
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
    { documentService: document, aiRewriteService: aiRewrite },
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
  const savedView = new SavedViewService(deps.repos.workspace, deps.repos.space, deps.sseHub);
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
      searchFtsRepo: deps.repos.searchFts,
    },
    document,
  );
  return { exportService, aiRewrite, highlight, template, share, savedView, workspaceStats, graph };
}

function createIntegrationFeatures(
  deps: CreateInkadeServicesDeps,
  core: CoreServices,
) {
  const { audit, document, outline, attachment, semanticSearch } = core;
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
  const tag = new TagService(
    deps.repos.tag,
    deps.repos.space,
    deps.sseHub,
    audit,
    core.notifyDocumentChanged,
  );
  const inboxFeed = new InboxFeedService(
    deps.repos.space,
    deps.repos.document,
    deps.repos.threadBinding,
    deps.repos.revisionLink,
  );
  const task = new TaskService(
    {
      tx: deps.repos.tx,
      outlineRepo: deps.repos.outline,
      documentRepo: deps.repos.document,
      revisionLinkRepo: deps.repos.revisionLink,
      spaceRepo: deps.repos.space,
      threadBindingRepo: deps.repos.threadBinding,
    },
    outline,
    document,
  );
  const calendar = new CalendarService(
    { calendarRepo: deps.repos.calendar, spaceRepo: deps.repos.space },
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

  return {
    publicSite,
    clipper,
    preferences,
    tag,
    inboxFeed,
    task,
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
  const content = createContentFeatures(deps, core);
  return { ...content, ...createIntegrationFeatures(deps, core) };
}
