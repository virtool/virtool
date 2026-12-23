ALTER TABLE "uploads" ADD COLUMN "error" text;--> statement-breakpoint
ALTER TABLE "uploads" ADD COLUMN "task_id" integer;--> statement-breakpoint
ALTER TABLE "uploads" ADD COLUMN "state" text GENERATED ALWAYS AS (case when "uploads"."ready" then 'ready' when "uploads"."error" is not null then 'failed' when "uploads"."task_id" is not null then 'processing' else 'uploading' end) STORED NOT NULL;--> statement-breakpoint
ALTER TABLE "uploads" ADD CONSTRAINT "uploads_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "uploads" ADD CONSTRAINT "ck_uploads_error" CHECK ("uploads"."error" is null or ("uploads"."task_id" is not null and not "uploads"."ready"));