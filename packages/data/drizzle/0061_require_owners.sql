DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.data_migrations
                 WHERE key = 'ownerless_rows' AND version = 1 AND status = 'passed')
  THEN RAISE EXCEPTION 'data migration ownerless_rows@1 has not passed';
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE "banners" ALTER COLUMN "user_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "legacy_samples" ALTER COLUMN "user_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "subtractions" ALTER COLUMN "user_id" SET NOT NULL;