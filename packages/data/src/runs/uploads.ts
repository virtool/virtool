import { and, eq, isNotNull, min, type SQL, sql } from "drizzle-orm";
import type { DbOrTx } from "../db/pg";
import { instruments } from "../db/schema/instruments";
import { runs } from "../db/schema/runs";
import { legacySamples } from "../db/schema/samples";
import { uploads } from "../db/schema/uploads";

/** Matches the instrument that an upload's header names. */
export function whereInstrumentOfUpload(): SQL {
	return eq(instruments.serial, uploads.headerInstrument);
}

/**
 * Matches the run that an upload's header identifies, given a join on
 * {@link whereInstrumentOfUpload}. At most one run matches.
 */
export function whereRunOfUpload(): SQL {
	return and(
		eq(runs.instrumentId, instruments.id),
		eq(runs.runNumber, uploads.headerRunNumber),
		eq(runs.flowcell, uploads.headerFlowcell),
	) as SQL;
}

/**
 * A subquery of when each run was first seen: the earliest creation date among
 * its row, uploads, and samples. It has one row for every run.
 *
 * Deleted uploads count, because creating a sample deletes the uploads it takes.
 *
 * The dates are aggregated once for all runs, because no index finds the uploads
 * of a single run.
 */
export function selectFirstSeen(db: DbOrTx) {
	// Unqualified in the outer query, so the date columns need distinct names.
	const uploadDates = db
		.select({
			runId: runs.id,
			firstUploadedAt: min(uploads.createdAt).as("first_uploaded_at"),
		})
		.from(uploads)
		.innerJoin(instruments, whereInstrumentOfUpload())
		.innerJoin(runs, whereRunOfUpload())
		.groupBy(runs.id)
		.as("upload_dates");

	const sampleDates = db
		.select({
			runId: legacySamples.run_id,
			firstSampledAt: min(legacySamples.created_at).as("first_sampled_at"),
		})
		.from(legacySamples)
		.where(isNotNull(legacySamples.run_id))
		.groupBy(legacySamples.run_id)
		.as("sample_dates");

	return db
		.select({
			runId: runs.id,
			firstSeenAt:
				sql`least(${uploadDates.firstUploadedAt}, ${sampleDates.firstSampledAt}, ${runs.createdAt})`
					.mapWith(runs.createdAt)
					.as("first_seen_at"),
		})
		.from(runs)
		.leftJoin(uploadDates, eq(uploadDates.runId, runs.id))
		.leftJoin(sampleDates, eq(sampleDates.runId, runs.id))
		.as("first_seen");
}
