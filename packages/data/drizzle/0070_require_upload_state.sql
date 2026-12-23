DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.data_migrations
                 WHERE key = 'upload_state' AND version = 1 AND status = 'passed')
  THEN RAISE EXCEPTION 'data migration upload_state@1 has not passed';
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE "uploads" ALTER COLUMN "state" SET NOT NULL;