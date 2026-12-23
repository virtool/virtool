ALTER TABLE "uploads" ADD COLUMN "error" text;--> statement-breakpoint
ALTER TABLE "uploads" ADD COLUMN "state" text;--> statement-breakpoint
ALTER TABLE "uploads" ADD CONSTRAINT "ck_uploads_state" CHECK ("uploads"."state" in ('failed', 'processing', 'ready', 'uploading'));--> statement-breakpoint
ALTER TABLE "uploads" ADD CONSTRAINT "ck_uploads_error" CHECK ("uploads"."error" is null or "uploads"."state" = 'failed');--> statement-breakpoint
-- Servers from earlier releases write only "ready", during and after this
-- migration. Give their rows the matching state. A writer that sets "state"
-- itself is left alone. Drop this when "ready" is dropped.
CREATE FUNCTION "sync_uploads_state"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (TG_OP = 'INSERT' AND NEW.state IS NULL)
    OR (TG_OP = 'UPDATE'
        AND NEW.ready IS DISTINCT FROM OLD.ready
        AND NEW.state IS NOT DISTINCT FROM OLD.state)
  THEN
    NEW.state := CASE WHEN NEW.ready THEN 'ready' ELSE 'uploading' END;
    NEW.error := NULL;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "uploads_sync_state" BEFORE INSERT OR UPDATE OF "ready" ON "uploads"
FOR EACH ROW EXECUTE FUNCTION "sync_uploads_state"();
