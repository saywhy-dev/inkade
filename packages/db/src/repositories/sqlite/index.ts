import type { Database } from "bun:sqlite";
import type { InkadeSqliteDb } from "../../client.ts";
import type { InkadeRepositories } from "../ports/index.ts";
import { createSqliteAiConfigRepo } from "./ai-config.repo.ts";
import { createSqliteAttachmentRepo } from "./attachment.repo.ts";
import { createSqliteAuditRepo } from "./audit.repo.ts";
import { createSqliteBriefingRepo } from "./briefing.repo.ts";
import { createSqliteCalendarRepo } from "./calendar.repo.ts";
import { createSqliteContextPackRepo } from "./context-pack.repo.ts";
import { createSqliteDocumentRepo } from "./document.repo.ts";
import { createSqliteEntityAttachmentRepo } from "./entity-attachment.repo.ts";
import { createSqliteEntityCommentRepo } from "./entity-comment.repo.ts";
import { createSqliteEntityLinkRepo } from "./entity-link.repo.ts";
import { createSqliteEntityPropertyRepo } from "./entity-property.repo.ts";
import { createSqliteEntityRootRepo } from "./entity-root.repo.ts";
import { createSqliteEntityTagRepo } from "./entity-tag.repo.ts";
import { createSqliteFocusSessionRepo } from "./focus-session.repo.ts";
import type { SqliteRepoContext } from "./helpers/common.ts";
import { createSqliteIdempotencyRepo } from "./idempotency.repo.ts";
import { createSqliteIngestRepo } from "./ingest.repo.ts";
import { createSqliteOutlineRepo } from "./outline.repo.ts";
import { createSqlitePreferencesRepo } from "./preferences.repo.ts";
import { createSqliteProjectRepo } from "./project.repo.ts";
import { createSqlitePublicSiteRepo } from "./public-site.repo.ts";
import { createSqliteRagIndexRepo } from "./rag-index.repo.ts";
import { createSqliteRevisionRepo } from "./revision-link.repo.ts";
import { createSqliteSavedViewRepo } from "./saved-view.repo.ts";
import { createSqliteSearchFtsRepo } from "./search-fts.repo.ts";
import { createSqliteShareRepo } from "./share.repo.ts";
import { createSqliteSpaceRepo } from "./space.repo.ts";
import { createSqliteStorageStatsRepo } from "./storage-stats.repo.ts";
import { createSqliteSyncRepo } from "./sync.repo.ts";
import { createSqliteTagRepo } from "./tag.repo.ts";
import { createSqliteTaskAssignmentRepo } from "./task-assignment.repo.ts";
import { createSqliteTaskReminderRepo } from "./task-reminder.repo.ts";
import { createSqliteTaskRepo } from "./task.repo.ts";
import { createSqliteThreadBindingRepo } from "./thread-binding.repo.ts";
import { createSqliteTokenRuleRepo } from "./token-rule.repo.ts";
import { SqliteTransactionRunner } from "./transaction.ts";
import { createSqliteWakeRepo } from "./wake.repo.ts";
import { createSqliteWorkflowStateRepo } from "./workflow-state.repo.ts";
import { createSqliteWorkspaceRepo } from "./workspace.repo.ts";

/**
 * Instantiates all narrow V2 domain SQLite repositories plus the reentrant TransactionRunner.
 */
export function createSqliteRepositories(
  sqlite: Database,
  db: InkadeSqliteDb,
): InkadeRepositories {
  const tx = new SqliteTransactionRunner(sqlite);
  const ctx: SqliteRepoContext = { sqlite, db, tx };
  return {
    dialect: "sqlite",
    tx,
    workspace: createSqliteWorkspaceRepo(ctx),
    space: createSqliteSpaceRepo(ctx),
    share: createSqliteShareRepo(ctx),
    publicSite: createSqlitePublicSiteRepo(ctx),
    savedView: createSqliteSavedViewRepo(ctx),
    document: createSqliteDocumentRepo(ctx),
    outline: createSqliteOutlineRepo(ctx),
    revision: createSqliteRevisionRepo(ctx),
    project: createSqliteProjectRepo(ctx),
    workflowState: createSqliteWorkflowStateRepo(ctx),
    task: createSqliteTaskRepo(ctx),
    taskReminder: createSqliteTaskReminderRepo(ctx),
    focusSession: createSqliteFocusSessionRepo(ctx),
    taskAssignment: createSqliteTaskAssignmentRepo(ctx),
    entityRoot: createSqliteEntityRootRepo(ctx),
    entityTag: createSqliteEntityTagRepo(ctx),
    entityLink: createSqliteEntityLinkRepo(ctx),
    entityAttachment: createSqliteEntityAttachmentRepo(ctx),
    entityComment: createSqliteEntityCommentRepo(ctx),
    entityProperty: createSqliteEntityPropertyRepo(ctx),
    idempotency: createSqliteIdempotencyRepo(ctx),
    threadBinding: createSqliteThreadBindingRepo(ctx),
    briefing: createSqliteBriefingRepo(ctx),
    wake: createSqliteWakeRepo(ctx),
    tokenRule: createSqliteTokenRuleRepo(ctx),
    audit: createSqliteAuditRepo(ctx),
    storageStats: createSqliteStorageStatsRepo(ctx),
    sync: createSqliteSyncRepo(ctx),
    tag: createSqliteTagRepo(ctx),
    attachment: createSqliteAttachmentRepo(ctx),
    searchFts: createSqliteSearchFtsRepo(ctx),
    ragIndex: createSqliteRagIndexRepo(ctx),
    aiConfig: createSqliteAiConfigRepo(ctx),
    preferences: createSqlitePreferencesRepo(ctx),
    calendar: createSqliteCalendarRepo(ctx),
    contextPack: createSqliteContextPackRepo(ctx),
    ingest: createSqliteIngestRepo(ctx),
  };
}

export * from "./transaction.ts";
export * from "./ai-config.repo.ts";
export * from "./attachment.repo.ts";
export * from "./audit.repo.ts";
export * from "./briefing.repo.ts";
export * from "./calendar.repo.ts";
export * from "./context-pack.repo.ts";
export * from "./document.repo.ts";
export * from "./entity-attachment.repo.ts";
export * from "./entity-comment.repo.ts";
export * from "./entity-link.repo.ts";
export * from "./entity-property.repo.ts";
export * from "./entity-root.repo.ts";
export * from "./entity-tag.repo.ts";
export * from "./focus-session.repo.ts";
export * from "./idempotency.repo.ts";
export * from "./ingest.repo.ts";
export * from "./outline.repo.ts";
export * from "./preferences.repo.ts";
export * from "./project.repo.ts";
export * from "./project-stats.ts";
export * from "./public-site.repo.ts";
export * from "./rag-index.repo.ts";
export * from "./revision-link.repo.ts";
export * from "./saved-view.repo.ts";
export * from "./search-fts.repo.ts";
export * from "./share.repo.ts";
export * from "./space.repo.ts";
export * from "./storage-stats.repo.ts";
export * from "./sync.repo.ts";
export * from "./tag.repo.ts";
export * from "./task-assignment.repo.ts";
export * from "./task-reminder.repo.ts";
export * from "./task.repo.ts";
export * from "./thread-binding.repo.ts";
export * from "./token-rule.repo.ts";
export * from "./wake.repo.ts";
export * from "./workflow-state.repo.ts";
export * from "./workspace.repo.ts";
