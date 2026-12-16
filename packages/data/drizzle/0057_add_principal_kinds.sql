ALTER TABLE "users" ALTER COLUMN "last_password_change" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "kind" text DEFAULT 'human' NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "kind_valid" CHECK ("users"."kind" in ('human', 'service', 'system', 'unknown'));--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "non_human_has_no_password" CHECK ("users"."kind" = 'human' or "users"."password" is null);--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "non_human_has_no_two_factor" CHECK ("users"."kind" = 'human' or "users"."two_factor_enabled" is not true);--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "non_human_is_normal" CHECK ("users"."kind" = 'human' or "users"."lifecycle_state" = 'normal');--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "human_has_last_password_change" CHECK ("users"."kind" <> 'human' or "users"."last_password_change" is not null);