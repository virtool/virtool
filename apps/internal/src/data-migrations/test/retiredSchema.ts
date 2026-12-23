import type { PgClient } from "@virtool/data/db/pg";
import {
	bigint,
	boolean,
	integer,
	pgTable,
	text,
	timestamp,
} from "drizzle-orm/pg-core";

/**
 * Add the upload state that migrations have dropped to a test database.
 *
 * A data migration that runs before the drop reads it, but a test database has
 * only the current schema. Uploads had no `state` then, so it becomes optional.
 */
export async function restoreRetiredUploadSchema(
	client: PgClient,
): Promise<void> {
	await client`
		ALTER TABLE public.uploads
			ADD COLUMN removed boolean DEFAULT false NOT NULL,
			ADD COLUMN removed_at timestamp,
			ADD COLUMN reserved boolean DEFAULT false NOT NULL,
			ALTER COLUMN state DROP NOT NULL
	`;
	await client`
		CREATE TABLE public.sample_uploads (
			id bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
			sample text NOT NULL,
			sample_id bigint,
			upload_id integer NOT NULL,
			index integer NOT NULL,
			CONSTRAINT sample_uploads_upload_id_key UNIQUE (upload_id)
		)
	`;
}

/**
 * Add the `users` columns that a migration has dropped to a test database.
 *
 * A data migration that runs before the drop reads them, but a test database
 * has only the current schema.
 */
export async function restoreRetiredUserSchema(
	client: PgClient,
): Promise<void> {
	await client`
		ALTER TABLE public.users
			ADD COLUMN handle text DEFAULT '' NOT NULL,
			ADD COLUMN display_username text
	`;
	await client`
		CREATE UNIQUE INDEX users_handle_lower_unique
		ON public.users USING btree (lower(handle)) WHERE handle <> ''
	`;
}

/** `sample_uploads`, which a migration dropped. */
export const sampleUploads = pgTable("sample_uploads", {
	id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
	sample: text("sample").notNull(),
	sample_id: bigint("sample_id", { mode: "number" }),
	upload_id: integer("upload_id").notNull(),
	index: integer("index").notNull(),
});

/** `uploads`, with the columns that a migration dropped. */
export const retiredUploads = pgTable("uploads", {
	id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
	createdAt: timestamp("created_at"),
	deletedAt: timestamp("deleted_at"),
	name: text("name"),
	nameOnDisk: text("name_on_disk"),
	ready: boolean("ready").notNull(),
	removed: boolean("removed").default(false).notNull(),
	removedAt: timestamp("removed_at"),
	reserved: boolean("reserved").default(false).notNull(),
	size: bigint("size", { mode: "number" }),
	storageKey: text("storage_key"),
	type: text("type"),
	userId: integer("user_id").notNull(),
});
