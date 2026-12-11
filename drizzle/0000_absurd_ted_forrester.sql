CREATE TABLE `access_grants` (
	`workspace_id` text NOT NULL,
	`id` text NOT NULL,
	`principal_id` text NOT NULL,
	`role` text NOT NULL,
	`entity_id` text,
	`modules` text NOT NULL,
	`valid_from` text NOT NULL,
	`valid_to` text,
	PRIMARY KEY(`workspace_id`, `id`),
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `grant_principal_idx` ON `access_grants` (`workspace_id`,`principal_id`);--> statement-breakpoint
CREATE TABLE `entities` (
	`workspace_id` text NOT NULL,
	`id` text NOT NULL,
	`type_id` text NOT NULL,
	`parent_id` text,
	`name` text NOT NULL,
	`status` text NOT NULL,
	`visibility` text NOT NULL,
	`version` integer NOT NULL,
	`payload` text NOT NULL,
	PRIMARY KEY(`workspace_id`, `id`),
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `entities_parent_idx` ON `entities` (`workspace_id`,`parent_id`);--> statement-breakpoint
CREATE INDEX `entities_type_idx` ON `entities` (`workspace_id`,`type_id`);--> statement-breakpoint
CREATE INDEX `entities_status_idx` ON `entities` (`workspace_id`,`status`);--> statement-breakpoint
CREATE TABLE `module_records` (
	`workspace_id` text NOT NULL,
	`collection` text NOT NULL,
	`id` text NOT NULL,
	`entity_id` text,
	`payload` text NOT NULL,
	PRIMARY KEY(`workspace_id`, `collection`, `id`),
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `module_entity_idx` ON `module_records` (`workspace_id`,`collection`,`entity_id`);--> statement-breakpoint
CREATE TABLE `object_types` (
	`workspace_id` text NOT NULL,
	`id` text NOT NULL,
	`payload` text NOT NULL,
	PRIMARY KEY(`workspace_id`, `id`),
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `relations` (
	`workspace_id` text NOT NULL,
	`id` text NOT NULL,
	`from_id` text NOT NULL,
	`to_id` text NOT NULL,
	`type` text NOT NULL,
	`payload` text NOT NULL,
	PRIMARY KEY(`workspace_id`, `id`),
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `relations_from_idx` ON `relations` (`workspace_id`,`from_id`);--> statement-breakpoint
CREATE INDEX `relations_to_idx` ON `relations` (`workspace_id`,`to_id`);--> statement-breakpoint
CREATE TABLE `workspaces` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`name` text NOT NULL,
	`mode` text DEFAULT 'demo' NOT NULL,
	`schema_version` integer DEFAULT 1 NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`initialized` integer DEFAULT 0 NOT NULL,
	`write_token` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `workspaces_owner_unique` ON `workspaces` (`owner_id`);