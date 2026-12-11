export * from "./transaction.ts";
export type { EntityScopePushdownFilter } from "../sqlite/scope-pushdown.ts";
export * from "./ai-config.port.ts";
export * from "./attachment.port.ts";
export * from "./audit.port.ts";
export * from "./briefing.port.ts";
export * from "./calendar.port.ts";
export * from "./context-pack.port.ts";
export * from "./document.port.ts";
export * from "./entity.port.ts";
export * from "./idempotency.port.ts";
export * from "./ingest.port.ts";
export * from "./outline.port.ts";
export * from "./preferences.port.ts";
export * from "./project.port.ts";
export * from "./public-site.port.ts";
export * from "./rag-index.port.ts";
export * from "./revision-link.port.ts";
export * from "./saved-view.port.ts";
export * from "./search-fts.port.ts";
export * from "./share.port.ts";
export * from "./space.port.ts";
export * from "./storage-stats.port.ts";
export * from "./sync.port.ts";
export * from "./tag.port.ts";
export * from "./task.port.ts";
export * from "./thread-binding.port.ts";
export * from "./token-rule.port.ts";
export * from "./wake.port.ts";
export * from "./workflow.port.ts";
export * from "./workspace.port.ts";
export * from "./kernel.port.ts";
export * from "./doc.port.ts";

import type { AiConfigRepo } from "./ai-config.port.ts";
import type { AttachmentRepo } from "./attachment.port.ts";
import type { AuditRepo } from "./audit.port.ts";
import type { BriefingRepo } from "./briefing.port.ts";
import type { CalendarRepo } from "./calendar.port.ts";
import type { ContextPackRepo } from "./context-pack.port.ts";
import type { DocumentRepo } from "./document.port.ts";
import type {
  EntityAttachmentRepo,
  EntityCommentRepo,
  EntityLinkRepo,
  EntityPropertyRepo,
  EntityRootRepo,
  EntityTagRepo,
} from "./entity.port.ts";
import type { IdempotencyRepo } from "./idempotency.port.ts";
import type { IngestRepo } from "./ingest.port.ts";
import type { OutlineRepo } from "./outline.port.ts";
import type { PreferencesRepo } from "./preferences.port.ts";
import type { ProjectRepo } from "./project.port.ts";
import type { PublicSiteRepo } from "./public-site.port.ts";
import type { RagIndexRepo } from "./rag-index.port.ts";
import type { RevisionRepo } from "./revision-link.port.ts";
import type { SavedViewRepo } from "./saved-view.port.ts";
import type { SearchFtsRepo } from "./search-fts.port.ts";
import type { ShareRepo } from "./share.port.ts";
import type { SpaceRepo } from "./space.port.ts";
import type { StorageStatsRepo } from "./storage-stats.port.ts";
import type { SyncRepo } from "./sync.port.ts";
import type { TagRepo } from "./tag.port.ts";
import type {
  FocusSessionRepo,
  TaskAssignmentRepo,
  TaskReminderRepo,
  TaskRepo,
} from "./task.port.ts";
import type { ThreadBindingRepo } from "./thread-binding.port.ts";
import type { TokenRuleRepo } from "./token-rule.port.ts";
import type { StorageDialect, TransactionRunner } from "./transaction.ts";
import type { WakeRepo } from "./wake.port.ts";
import type { WorkflowStateRepo } from "./workflow.port.ts";
import type { WorkspaceRepo } from "./workspace.port.ts";

/**
 * Typed collection of narrow V2 domain repository ports + TransactionRunner.
 * Services and helpers destructure ONLY the narrow ports they actually depend on.
 */
export interface InkadeRepositories {
  readonly dialect: StorageDialect;
  readonly tx: TransactionRunner;
  readonly workspace: WorkspaceRepo;
  readonly space: SpaceRepo;
  readonly share: ShareRepo;
  readonly publicSite: PublicSiteRepo;
  readonly savedView: SavedViewRepo;
  readonly document: DocumentRepo;
  readonly outline: OutlineRepo;
  readonly revision: RevisionRepo;
  readonly project: ProjectRepo;
  readonly workflowState: WorkflowStateRepo;
  readonly task: TaskRepo;
  readonly taskReminder: TaskReminderRepo;
  readonly focusSession: FocusSessionRepo;
  readonly taskAssignment: TaskAssignmentRepo;
  readonly entityRoot: EntityRootRepo;
  readonly entityTag: EntityTagRepo;
  readonly entityLink: EntityLinkRepo;
  readonly entityAttachment: EntityAttachmentRepo;
  readonly entityComment: EntityCommentRepo;
  readonly entityProperty: EntityPropertyRepo;
  readonly idempotency: IdempotencyRepo;
  readonly threadBinding: ThreadBindingRepo;
  readonly briefing: BriefingRepo;
  readonly wake: WakeRepo;
  readonly tokenRule: TokenRuleRepo;
  readonly audit: AuditRepo;
  readonly storageStats: StorageStatsRepo;
  readonly sync: SyncRepo;
  readonly tag: TagRepo;
  readonly attachment: AttachmentRepo;
  readonly searchFts: SearchFtsRepo;
  readonly ragIndex: RagIndexRepo;
  readonly aiConfig: AiConfigRepo;
  readonly preferences: PreferencesRepo;
  readonly calendar: CalendarRepo;
  readonly contextPack: ContextPackRepo;
  readonly ingest: IngestRepo;
}
