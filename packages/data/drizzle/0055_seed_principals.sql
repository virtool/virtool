DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.data_migrations
                 WHERE key = 'principal_seed' AND version = 1 AND status = 'passed')
  THEN RAISE EXCEPTION 'data migration principal_seed@1 has not passed';
  END IF;
END $$;
