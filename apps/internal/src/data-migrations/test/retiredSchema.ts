import {
	bigint,
	boolean,
	integer,
	pgTable,
	text,
	timestamp,
} from "drizzle-orm/pg-core";

/** `sample_uploads`, which the schema mirror no longer declares. */
export const sampleUploads = pgTable("sample_uploads", {
	id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
	sample: text("sample").notNull(),
	sample_id: bigint("sample_id", { mode: "number" }),
	upload_id: integer("upload_id").notNull(),
	index: integer("index").notNull(),
});

/** `uploads`, with the columns that the schema mirror no longer declares. */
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
