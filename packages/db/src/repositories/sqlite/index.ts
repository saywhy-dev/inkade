import type { Database } from "bun:sqlite";
import type { InkadeSqliteDb } from "../../client.ts";
import type { InkadeRepositories } from "../ports/index.ts";
import { SqliteAiConfigRepo } from "./ai-config.repo.ts";
import { SqliteAttachmentRepo } from "./attachment.repo.ts";
import { SqliteAuditRepo } from "./audit.repo.ts";
import { SqliteBriefingRepo } from "./briefing.repo.ts";
import { SqliteCalendarRepo } from "./calendar.repo.ts";
import { SqliteContextPackRepo } from "./context-pack.repo.ts";
import { SqliteDocumentRepo } from "./document.repo.ts";
import type { SqliteRepoContext } from "./helpers.ts";
import { SqliteIdempotencyRepo } from "./idempotency.repo.ts";
import { SqliteIngestRepo } from "./ingest.repo.ts";
import { SqliteOutlineRepo } from "./outline.repo.ts";
import { SqlitePreferencesRepo } from "./preferences.repo.ts";
import { SqlitePropertySchemaRepo } from "./property-schema.repo.ts";
import { SqlitePublicSiteRepo } from "./public-site.repo.ts";
import { SqliteRagIndexRepo } from "./rag-index.repo.ts";
import { SqliteRevisionLinkRepo } from "./revision-link.repo.ts";
import { SqliteSearchFtsRepo } from "./search-fts.repo.ts";
import { SqliteShareRepo } from "./share.repo.ts";
import { SqliteSpaceRepo } from "./space.repo.ts";
import { SqliteStorageStatsRepo } from "./storage-stats.repo.ts";
import { SqliteSyncRepo } from "./sync.repo.ts";
import { SqliteTagRepo } from "./tag.repo.ts";
import { SqliteThreadBindingRepo } from "./thread-binding.repo.ts";
import { SqliteTokenRuleRepo } from "./token-rule.repo.ts";
import { SqliteTransactionRunner } from "./transaction.ts";
import { SqliteWakeRepo } from "./wake.repo.ts";
import { SqliteWorkspaceRepo } from "./workspace.repo.ts";

/**
 * Instantiates all narrow domain SQLite repositories plus the reentrant TransactionRunner.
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
    workspace: new SqliteWorkspaceRepo(ctx),
    space: new SqliteSpaceRepo(ctx),
    share: new SqliteShareRepo(ctx),
    publicSite: new SqlitePublicSiteRepo(ctx),
    propertySchema: new SqlitePropertySchemaRepo(ctx),
    document: new SqliteDocumentRepo(ctx),
    idempotency: new SqliteIdempotencyRepo(ctx),
    outline: new SqliteOutlineRepo(ctx),
    revisionLink: new SqliteRevisionLinkRepo(ctx),
    threadBinding: new SqliteThreadBindingRepo(ctx),
    briefing: new SqliteBriefingRepo(ctx),
    wake: new SqliteWakeRepo(ctx),
    tokenRule: new SqliteTokenRuleRepo(ctx),
    audit: new SqliteAuditRepo(ctx),
    storageStats: new SqliteStorageStatsRepo(ctx),
    sync: new SqliteSyncRepo(ctx),
    tag: new SqliteTagRepo(ctx),
    attachment: new SqliteAttachmentRepo(ctx),
    searchFts: new SqliteSearchFtsRepo(ctx),
    ragIndex: new SqliteRagIndexRepo(ctx),
    aiConfig: new SqliteAiConfigRepo(ctx),
    preferences: new SqlitePreferencesRepo(ctx),
    calendar: new SqliteCalendarRepo(ctx),
    contextPack: new SqliteContextPackRepo(ctx),
    ingest: new SqliteIngestRepo(ctx),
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
export * from "./ingest.repo.ts";
export * from "./outline.repo.ts";
export * from "./preferences.repo.ts";
export * from "./property-schema.repo.ts";
export * from "./public-site.repo.ts";
export * from "./rag-index.repo.ts";
export * from "./revision-link.repo.ts";
export * from "./search-fts.repo.ts";
export * from "./share.repo.ts";
export * from "./space.repo.ts";
export * from "./storage-stats.repo.ts";
export * from "./sync.repo.ts";
export * from "./thread-binding.repo.ts";
export * from "./token-rule.repo.ts";
export * from "./wake.repo.ts";
export * from "./workspace.repo.ts";
