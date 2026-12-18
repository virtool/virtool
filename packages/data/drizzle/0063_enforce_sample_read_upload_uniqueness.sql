DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.data_migrations
                 WHERE key = 'sample_read_uploads' AND version = 1 AND status = 'passed')
  THEN RAISE EXCEPTION 'data migration sample_read_uploads@1 has not passed';
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE "sample_reads" ADD CONSTRAINT "sample_reads_upload_key" UNIQUE("upload");