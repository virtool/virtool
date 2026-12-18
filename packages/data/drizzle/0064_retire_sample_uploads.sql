DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.data_migrations
                 WHERE key = 'retired_upload_state' AND version = 1 AND status = 'passed')
  THEN RAISE EXCEPTION 'data migration retired_upload_state@1 has not passed';
  END IF;
END $$;
--> statement-breakpoint
-- The mirror no longer declares sample_uploads, uploads.reserved,
-- uploads.removed, or uploads.removed_at. Servers from earlier releases still
-- name them, so a later release drops them. New servers don't delete
-- sample_uploads rows, so its foreign keys would block the deletion of samples
-- and uploads.
ALTER TABLE "sample_uploads" DROP CONSTRAINT "sample_uploads_sample_id_fkey";--> statement-breakpoint
ALTER TABLE "sample_uploads" DROP CONSTRAINT "sample_uploads_upload_id_fkey";
