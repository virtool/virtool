CREATE TABLE "upload_usage_snapshots" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "upload_usage_snapshots_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"task_id" integer NOT NULL,
	"recorded_at" timestamp NOT NULL,
	"pending_count" integer NOT NULL,
	"kept_count" integer NOT NULL,
	"pending_size" bigint NOT NULL,
	"kept_size" bigint NOT NULL,
	CONSTRAINT "upload_usage_snapshots_task_id_key" UNIQUE("task_id"),
	CONSTRAINT "ck_upload_usage_snapshots_pending_count" CHECK ("upload_usage_snapshots"."pending_count" >= 0),
	CONSTRAINT "ck_upload_usage_snapshots_kept_count" CHECK ("upload_usage_snapshots"."kept_count" >= 0),
	CONSTRAINT "ck_upload_usage_snapshots_pending_size" CHECK ("upload_usage_snapshots"."pending_size" >= 0),
	CONSTRAINT "ck_upload_usage_snapshots_kept_size" CHECK ("upload_usage_snapshots"."kept_size" >= 0)
);
