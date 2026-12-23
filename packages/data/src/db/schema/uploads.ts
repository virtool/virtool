// Schema for the `uploads` table.

import type { UploadState, UploadType } from "@virtool/contracts";
import { sql } from "drizzle-orm";
import {
	bigint,
	boolean,
	check,
	foreignKey,
	integer,
	pgTable,
	smallint,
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
		deletedAt: timestamp("deleted_at"),
		// Why the upload failed. Only set when `state` is `failed`.
		error: text("error"),
		name: text("name"),
		nameOnDisk: text("name_on_disk"),
		// `state` replaces this. Servers from earlier releases write only `ready`,
		// and a database trigger sets `state` for them, so write both together.
		ready: boolean("ready")
			.$defaultFn(() => false)
			.notNull(),
		// Read sizes routinely exceed 2 GiB, past the range of a 32-bit integer,
		// hence `bigint`. `mode: "number"` is safe up to 2^53.
		size: bigint("size", { mode: "number" }),
		// The byte length the client declared at init for a chunked upload, locked
		// before any bytes are staged. Finalize records the storage object's size
		// only when it equals this, so a partial or empty block list cannot be
		// recorded as ready. Null on rows that never went through the chunked path.
		expectedSize: bigint("expected_size", { mode: "number" }),
		// The run identity read from the first FASTQ header of a reads upload. All
		// null when the header could not be read or names no run. The read side is
		// only set when the identity is.
		headerFlowcell: text("header_flowcell"),
		headerInstrument: text("header_instrument"),
		headerLane: integer("header_lane"),
		headerReadSide: smallint("header_read_side"),
		headerRunNumber: integer("header_run_number"),
		state: text("state").$type<UploadState>().notNull(),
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
		check(
			"ck_uploads_state",
			sql`${table.state} in ('failed', 'processing', 'ready', 'uploading')`,
		),
		check(
			"ck_uploads_error",
			sql`${table.error} is null or ${table.state} = 'failed'`,
		),
		check(
			"ck_uploads_header_complete",
			sql`(${table.headerInstrument} is null) = (${table.headerRunNumber} is null) and (${table.headerRunNumber} is null) = (${table.headerFlowcell} is null) and (${table.headerFlowcell} is null) = (${table.headerLane} is null)`,
		),
		check(
			"ck_uploads_header_read_side",
			sql`(${table.headerReadSide} is null) or (${table.headerReadSide} in (1, 2) and ${table.headerInstrument} is not null)`,
		),
	],
);

/** A row from the `uploads` table. */
export type UploadRow = typeof uploads.$inferSelect;
