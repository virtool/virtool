-- 8 was the default minimum, and no form could change it, so a stored 8 is the
-- old default and becomes the new one. Other values are clamped to the allowed
-- range. Stored passwords are not checked again; the minimum applies when a
-- password is next set.
UPDATE "settings" SET "minimum_password_length" = 15 WHERE "minimum_password_length" = 8;--> statement-breakpoint
UPDATE "settings" SET "minimum_password_length" = LEAST(GREATEST("minimum_password_length", 8), 64);--> statement-breakpoint
ALTER TABLE "settings" ADD CONSTRAINT "ck_settings_minimum_password_length" CHECK ("settings"."minimum_password_length" >= 8 AND "settings"."minimum_password_length" <= 64);
