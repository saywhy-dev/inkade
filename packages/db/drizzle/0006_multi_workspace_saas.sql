CREATE TABLE IF NOT EXISTS `workspace_members` (
  `workspace_id` text NOT NULL REFERENCES `workspaces`(`id`) ON DELETE CASCADE,
  `user_id` text NOT NULL,
  `role` text DEFAULT 'editor' NOT NULL,
  `joined_at` text NOT NULL,
  `updated_at` text NOT NULL,
  PRIMARY KEY (`workspace_id`, `user_id`)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_workspace_members_user` ON `workspace_members` (`user_id`, `workspace_id`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `workspace_invitations` (
  `id` text PRIMARY KEY NOT NULL,
  `workspace_id` text NOT NULL REFERENCES `workspaces`(`id`) ON DELETE CASCADE,
  `email` text NOT NULL,
  `role` text DEFAULT 'editor' NOT NULL,
  `token_hash` text NOT NULL,
  `token_prefix` text NOT NULL,
  `invited_by_user_id` text NOT NULL,
  `expires_at` text NOT NULL,
  `accepted_at` text,
  `accepted_by_user_id` text,
  `revoked_at` text,
  `created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `workspace_invitations_token_hash_unique` ON `workspace_invitations` (`token_hash`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_workspace_invitations_ws` ON `workspace_invitations` (`workspace_id`, `created_at`);
--> statement-breakpoint
INSERT OR IGNORE INTO `workspace_members` (`workspace_id`, `user_id`, `role`, `joined_at`, `updated_at`)
SELECT `id`, `owner_user_id`, 'owner', `created_at`, `updated_at`
FROM `workspaces`
WHERE `owner_user_id` IS NOT NULL AND `owner_user_id` != '';
