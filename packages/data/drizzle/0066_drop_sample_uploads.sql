DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.data_migrations
                 WHERE key = 'dropped_upload_state' AND version = 1 AND status = 'passed')
  THEN RAISE EXCEPTION 'data migration dropped_upload_state@1 has not passed';
  END IF;
END $$;
--> statement-breakpoint
DROP TABLE "sample_uploads";--> statement-breakpoint
ALTER TABLE "uploads" DROP COLUMN "removed";--> statement-breakpoint
ALTER TABLE "uploads" DROP COLUMN "removed_at";--> statement-breakpoint
ALTER TABLE "uploads" DROP COLUMN "reserved";
