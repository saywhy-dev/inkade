export * from "./search-fts.port.ts";
export * from "./rag-index.port.ts";
export * from "./sync.port.ts";
export * from "./audit.port.ts";
export * from "./wake.port.ts";
export * from "./token-rule.port.ts";
export * from "./idempotency.port.ts";
export * from "./storage-stats.port.ts";
export * from "./attachment.port.ts";
export * from "./entity.port.ts";

import type { AttachmentRepo } from "./attachment.port.ts";
import type { AuditRepo } from "./audit.port.ts";
import type {
  EntityAttachmentRepo,
  EntityCommentRepo,
  EntityLinkRepo,
  EntityPropertyRepo,
  EntityRootRepo,
  EntityTagRepo,
} from "./entity.port.ts";
import type { IdempotencyRepo } from "./idempotency.port.ts";
import type { RagIndexRepo } from "./rag-index.port.ts";
import type { SearchFtsRepo } from "./search-fts.port.ts";
import type { StorageStatsRepo } from "./storage-stats.port.ts";
import type { SyncRepo } from "./sync.port.ts";
import type { TokenRuleRepo } from "./token-rule.port.ts";
import type { WakeRepo } from "./wake.port.ts";

/** Subset of cross-cutting entity-agnostic kernel repositories. */
export interface InkadeKernelRepositories {
  readonly searchFts: SearchFtsRepo;
  readonly ragIndex: RagIndexRepo;
  readonly sync: SyncRepo;
  readonly audit: AuditRepo;
  readonly wake: WakeRepo;
  readonly tokenRule: TokenRuleRepo;
  readonly idempotency: IdempotencyRepo;
  readonly storageStats: StorageStatsRepo;
  readonly attachment: AttachmentRepo;
  readonly entityRoot: EntityRootRepo;
  readonly entityTag: EntityTagRepo;
  readonly entityLink: EntityLinkRepo;
  readonly entityAttachment: EntityAttachmentRepo;
  readonly entityComment: EntityCommentRepo;
  readonly entityProperty: EntityPropertyRepo;
}
