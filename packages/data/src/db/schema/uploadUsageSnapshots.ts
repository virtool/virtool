import { sql } from "drizzle-orm";
import {
	bigint,
	check,
	integer,
	pgTable,
	timestamp,
	unique,
} from "drizzle-orm/pg-core";

export const uploadUsageSnapshots = pgTable(
	"upload_usage_snapshots",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		task_id: integer("task_id").notNull(),
		recorded_at: timestamp("recorded_at").notNull(),
		pending_count: integer("pending_count").notNull(),
		kept_count: integer("kept_count").notNull(),
		pending_size: bigint("pending_size", { mode: "number" }).notNull(),
		kept_size: bigint("kept_size", { mode: "number" }).notNull(),
	},
	(table) => [
		unique("upload_usage_snapshots_task_id_key").on(table.task_id),
		check(
			"ck_upload_usage_snapshots_pending_count",
			sql`${table.pending_count} >= 0`,
		),
		check(
			"ck_upload_usage_snapshots_kept_count",
			sql`${table.kept_count} >= 0`,
		),
		check(
			"ck_upload_usage_snapshots_pending_size",
			sql`${table.pending_size} >= 0`,
		),
		check("ck_upload_usage_snapshots_kept_size", sql`${table.kept_size} >= 0`),
	],
);

/** A recorded aggregate of upload rows, split by what the upload sweep would delete. */
export type UploadUsageSnapshotRow = typeof uploadUsageSnapshots.$inferSelect;
