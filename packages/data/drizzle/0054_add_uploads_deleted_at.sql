ALTER TABLE "uploads" ALTER COLUMN "removed" SET DEFAULT false;--> statement-breakpoint
ALTER TABLE "uploads" ALTER COLUMN "reserved" SET DEFAULT false;--> statement-breakpoint
ALTER TABLE "uploads" ADD COLUMN "deleted_at" timestamp;