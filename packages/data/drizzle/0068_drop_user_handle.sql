DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.data_migrations
                 WHERE key = 'username_assignment' AND version = 1 AND status = 'passed')
  THEN RAISE EXCEPTION 'data migration username_assignment@1 has not passed';
  END IF;
END $$;
--> statement-breakpoint
DROP INDEX "users_handle_lower_unique";--> statement-breakpoint
ALTER TABLE "users" DROP COLUMN "handle";--> statement-breakpoint
ALTER TABLE "users" DROP COLUMN "display_username";--> statement-breakpoint
ALTER TABLE "users" DROP CONSTRAINT "pending_has_no_username";--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "username_matches_lifecycle_state" CHECK (("users"."lifecycle_state" = 'pending') = ("users"."username" is null));
