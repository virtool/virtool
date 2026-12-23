import type { UploadUsageSnapshot } from "@virtool/contracts";
import { asc, sql } from "drizzle-orm";
import type { Db } from "../db/pg";
import { uploads } from "../db/schema/uploads";
import { uploadUsageSnapshots } from "../db/schema/uploadUsageSnapshots";
import { whereUploadStale, whereUploadSweepable } from "./data";

const UPLOAD_USAGE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Record the current upload rows once per task, split by whether the upload
 * sweep would delete them, and expire old snapshots.
 *
 * `ageSeconds` is the age past which the sweep deletes an unfinished upload.
 * Only finished rows with a storage key add to a size.
 */
export async function recordUploadUsage(
	db: Db,
	taskId: number,
	ageSeconds: number,
	recordedAt: Date = new Date(),
): Promise<UploadUsageSnapshot> {
	const cutoff = new Date(recordedAt.getTime() - UPLOAD_USAGE_RETENTION_MS);

	return db.transaction(async (tx) => {
		const [snapshot] = await tx.execute<
			Omit<UploadUsageSnapshot, "recordedAt"> & { recordedAt: string }
		>(sql`
			insert into ${uploadUsageSnapshots} (task_id, recorded_at, pending_count, kept_count, pending_size, kept_size)
			select
				${taskId},
				${sql.param(recordedAt, uploadUsageSnapshots.recorded_at)},
				count(*) filter (where pending)::int,
				count(*) filter (where not pending)::int,
				coalesce(sum(size) filter (where pending and stored), 0),
				coalesce(sum(size) filter (where not pending and stored), 0)
			from (
				select
					${uploads.size} as size,
					(${uploads.storageKey} is not null and ${uploads.state} <> 'uploading') as stored,
					-- The stale predicate is NULL for a row with no created_at.
					coalesce(${whereUploadStale(tx, ageSeconds)} or ${whereUploadSweepable(tx)}, false) as pending
				from ${uploads}
			) as upload_rows
			on conflict (task_id) do update
			set task_id = excluded.task_id
			returning
				${uploadUsageSnapshots.recorded_at} as "recordedAt",
				${uploadUsageSnapshots.pending_count} as "pendingCount",
				${uploadUsageSnapshots.kept_count} as "keptCount",
				${uploadUsageSnapshots.pending_size}::float8 as "pendingSize",
				${uploadUsageSnapshots.kept_size}::float8 as "keptSize"
		`);

		if (!snapshot) {
			throw new Error("failed to record upload usage");
		}

		await tx.execute(
			sql`delete from ${uploadUsageSnapshots}
				where ${uploadUsageSnapshots.recorded_at} < ${sql.param(cutoff, uploadUsageSnapshots.recorded_at)}`,
		);

		// A raw query returns the naive UTC column as text with no offset.
		return { ...snapshot, recordedAt: new Date(`${snapshot.recordedAt}+0000`) };
	});
}

/** List retained upload-usage snapshots from oldest to newest. */
export async function listUploadUsage(db: Db): Promise<UploadUsageSnapshot[]> {
	const rows = await db
		.select()
		.from(uploadUsageSnapshots)
		.orderBy(
			asc(uploadUsageSnapshots.recorded_at),
			asc(uploadUsageSnapshots.id),
		);

	return rows.map((row) => ({
		keptCount: row.kept_count,
		keptSize: row.kept_size,
		pendingCount: row.pending_count,
		pendingSize: row.pending_size,
		recordedAt: row.recorded_at,
	}));
}
