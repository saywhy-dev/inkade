-- Sync revocation history + idempotency short-lease hardening.
-- Every column is additive and nullable so existing databases upgrade losslessly.
--
-- sync_changelog keeps a cumulative history of the spaces a document has ever occupied
-- (`prev_space_ids_json`) so an A->B->C->D chained move still emits a revocation tombstone to a
-- token scoped to A. `prev_kind` / `prev_tags_json` snapshot the document metadata the token could
-- have observed before a trash / tag / kind change, letting scoped delta pulls emit a content-free
-- `del` tombstone instead of leaking a stale document forever.
ALTER TABLE `sync_changelog` ADD COLUMN `prev_space_ids_json` text;
--> statement-breakpoint
ALTER TABLE `sync_changelog` ADD COLUMN `prev_kind` text;
--> statement-breakpoint
ALTER TABLE `sync_changelog` ADD COLUMN `prev_tags_json` text;
--> statement-breakpoint
-- idempotency_keys gains a short-lived claim lease. A crashed process that never completes its
-- pending row is reclaimed after `pending_expires_at` instead of blocking the key for the full
-- 24h dedupe TTL; `claim_token` makes completion conditional on still owning the claim.
ALTER TABLE `idempotency_keys` ADD COLUMN `pending_expires_at` text;
--> statement-breakpoint
ALTER TABLE `idempotency_keys` ADD COLUMN `claim_token` text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_idempotency_keys_pending_expires_at` ON `idempotency_keys` (`pending_expires_at`);
