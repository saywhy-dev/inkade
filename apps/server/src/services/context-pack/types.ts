import type {
  AuditRepo,
  ContextPackRepo,
  DocumentRepo,
  EntityCommentRepo,
  EntityLinkRepo,
  EntityTagRepo,
  OutlineRepo,
  ProjectRepo,
  SavedViewRepo,
  SpaceRepo,
  TaskRepo,
  TokenRuleRepo,
  WorkspaceRepo,
} from "@inkade/db";
import type { ViewQueryService } from "../view-query-service.ts";

export interface ContextPackServiceDeps {
  readonly contextPackRepo: ContextPackRepo;
  readonly documentRepo: DocumentRepo;
  readonly outlineRepo: OutlineRepo;
  readonly entityLinkRepo: EntityLinkRepo;
  readonly savedViewRepo: SavedViewRepo;
  readonly spaceRepo: SpaceRepo;
  readonly workspaceRepo: WorkspaceRepo;
  readonly tokenRuleRepo: TokenRuleRepo;
  readonly auditRepo: AuditRepo;
  readonly viewQuery: ViewQueryService;
  readonly taskRepo?: TaskRepo | undefined;
  readonly projectRepo?: ProjectRepo | undefined;
  readonly entityCommentRepo?: EntityCommentRepo | undefined;
  readonly entityTagRepo?: EntityTagRepo | undefined;
}
