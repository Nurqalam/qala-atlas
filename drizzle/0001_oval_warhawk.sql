CREATE TABLE `workspace_invitations` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`email` text NOT NULL,
	`organization_id` text,
	`role` text NOT NULL,
	`entity_ids` text NOT NULL,
	`modules` text NOT NULL,
	`valid_to` text,
	`token_hash` text NOT NULL,
	`expires_at` text NOT NULL,
	`created_at` text NOT NULL,
	`created_by` text NOT NULL,
	`accepted_at` text,
	`accepted_by` text,
	`claim_token` text,
	`revoked_at` text,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `invite_token_unique` ON `workspace_invitations` (`token_hash`);--> statement-breakpoint
CREATE INDEX `invite_workspace_idx` ON `workspace_invitations` (`workspace_id`);--> statement-breakpoint
CREATE TABLE `workspace_members` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`principal_id` text NOT NULL,
	`email` text NOT NULL,
	`organization_id` text,
	`role` text NOT NULL,
	`entity_ids` text NOT NULL,
	`modules` text NOT NULL,
	`valid_from` text NOT NULL,
	`valid_to` text,
	`revoked_at` text,
	`version` integer DEFAULT 1 NOT NULL,
	`created_by` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `member_workspace_principal_unique` ON `workspace_members` (`workspace_id`,`principal_id`);--> statement-breakpoint
CREATE INDEX `member_principal_idx` ON `workspace_members` (`principal_id`);