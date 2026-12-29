DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.data_migrations
                 WHERE key = 'run_info' AND version = 1 AND status = 'passed')
  THEN RAISE EXCEPTION 'data migration run_info@1 has not passed';
  END IF;
END $$;
