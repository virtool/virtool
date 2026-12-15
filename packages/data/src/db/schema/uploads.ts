// Schema for the `uploads` table.

import type { UploadType } from "@virtool/contracts";
import { sql } from "drizzle-orm";
import {
	bigint,
	boolean,
	check,
	foreignKey,
	integer,
	pgTable,
	text,
	timestamp,
	unique,
} from "drizzle-orm/pg-core";
import { users } from "./users";

export const uploads = pgTable(
	"uploads",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		createdAt: timestamp("created_at"),
		// Replaces `removed` and `removed_at`. Both forms are written together, and
		// a row counts as deleted when either `removed` is true or this is set.
		deletedAt: timestamp("deleted_at"),
		name: text("name"),
		nameOnDisk: text("name_on_disk"),
		ready: boolean("ready")
			.$defaultFn(() => false)
			.notNull(),
		removed: boolean("removed").default(false).notNull(),
		removedAt: timestamp("removed_at"),
		reserved: boolean("reserved").default(false).notNull(),
		// Read sizes routinely exceed 2 GiB, past the range of a 32-bit integer,
		// hence `bigint`. `mode: "number"` is safe up to 2^53.
		size: bigint("size", { mode: "number" }),
		// The byte length the client declared at init for a chunked upload, locked
		// before any bytes are staged. Finalize records the storage object's size
		// only when it equals this, so a partial or empty block list cannot be
		// recorded as ready. Null on rows that never went through the chunked path.
		expectedSize: bigint("expected_size", { mode: "number" }),
		// The upload's complete object-storage key. Null means no object exists:
		// Virtool once deleted upload rows aggressively, and the rows that went
		// missing were backfilled from legacy samples with no bytes behind them.
		// Every new upload records a key.
		storageKey: text("storage_key"),
		// The `hmm` member the old `uploadtype` enum carried is gone: the migration
		// that replaced the enum deleted those rows.
		type: text("type").$type<UploadType>(),
		uploadedAt: timestamp("uploaded_at"),
		userId: integer("user_id").notNull(),
	},
	(table) => [
		foreignKey({
			columns: [table.userId],
			foreignColumns: [users.id],
			name: "uploads_user_id_fkey",
		}),
		unique("uploads_name_on_disk_key").on(table.nameOnDisk),
		unique("uploads_storage_key_key").on(table.storageKey),
		check(
			"ck_uploads_type",
			sql`${table.type} in ('reference', 'reads', 'subtraction')`,
		),
	],
);

/** A row from the `uploads` table. */
export type UploadRow = typeof uploads.$inferSelect;
