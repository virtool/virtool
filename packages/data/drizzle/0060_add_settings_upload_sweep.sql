-- Backfill existing settings with 30 days and an enabled sweep, matching
-- DEFAULT_UPLOAD_SWEEP_AGE_DAYS. Future inserts supply the values from
-- DEFAULT_SETTINGS, so drop the SQL defaults.
ALTER TABLE "settings" ADD COLUMN "upload_sweep_age_days" integer NOT NULL DEFAULT 30;--> statement-breakpoint
ALTER TABLE "settings" ALTER COLUMN "upload_sweep_age_days" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "upload_sweep_enabled" boolean NOT NULL DEFAULT true;--> statement-breakpoint
ALTER TABLE "settings" ALTER COLUMN "upload_sweep_enabled" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "settings" ADD CONSTRAINT "ck_settings_upload_sweep_age_days" CHECK ("settings"."upload_sweep_age_days" >= 7 AND "settings"."upload_sweep_age_days" <= 365);
