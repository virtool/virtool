DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.data_migrations
                 WHERE key = 'upload_claims' AND version = 1 AND status = 'passed')
  THEN RAISE EXCEPTION 'data migration upload_claims@1 has not passed';
  END IF;
END $$;
