import { type DataMigrationArgs, defineAudit } from "../define";

type Transaction = Parameters<
	Parameters<DataMigrationArgs["client"]["begin"]>[1]
>[0];

/**
 * Each legacy text key with the one sample it names.
 *
 * A sample's key is its legacy id, or its primary key if it has none. A key that
 * names two samples is left out, because it identifies neither.
 */
function sampleKeys(sql: Transaction) {
	return sql`
		SELECT key, min(id) AS sample_id
		FROM (
			SELECT id, COALESCE(NULLIF(legacy_id, ''), id::text) AS key
			FROM public.legacy_samples
		) AS keyed
		GROUP BY key
		HAVING count(*) = 1
	`;
}

/** Each `sample_uploads` row whose sample exists, with that sample's id. */
export function sampleClaims(sql: Transaction) {
	return sql`
		SELECT
			su.id,
			su.upload_id,
			su.index,
			COALESCE(su.sample_id, k.sample_id) AS sample_id
		FROM public.sample_uploads AS su
		LEFT JOIN (${sampleKeys(sql)}) AS k ON k.key = su.sample
		WHERE COALESCE(su.sample_id, k.sample_id) IS NOT NULL
	`;
}

/** Fill `sample_id` from the text key, unless the sample has a read of that name. */
async function repairSampleIds(sql: Transaction): Promise<number> {
	const repaired = await sql`
		UPDATE public.sample_reads AS sr
		SET sample_id = k.sample_id
		FROM (${sampleKeys(sql)}) AS k
		WHERE sr.sample_id IS NULL
		  AND k.key = sr.sample
		  AND NOT EXISTS (
		  	SELECT 1 FROM public.sample_reads AS other
		  	WHERE other.sample_id = k.sample_id AND other.name = sr.name
		  )
	`;

	return repaired.count;
}

/**
 * Point reads with a null or shared upload at the upload that their sample
 * claims for their position.
 *
 * Finalize links reads to uploads by position, so `reads_1` came from the
 * sample's first upload and `reads_2` from its second. Uploads that tie for a
 * position are skipped.
 *
 * A repair can make a read share its upload with one that was not shared before,
 * so this repeats until nothing changes. A repaired read already names its
 * claimed upload and never matches again, so the loop ends.
 */
async function repairUploads(
	sql: Transaction,
	signal: AbortSignal,
): Promise<number> {
	let total = 0;

	while (true) {
		signal.throwIfAborted();

		const repaired = await sql`
			WITH positions AS (
				SELECT
					sample_id,
					upload_id,
					rank() OVER (PARTITION BY sample_id ORDER BY index) AS position,
					count(*) OVER (PARTITION BY sample_id, index) AS ties
				FROM (${sampleClaims(sql)}) AS claims
			)
			UPDATE public.sample_reads AS sr
			SET upload = p.upload_id
			FROM positions AS p
			WHERE p.sample_id = sr.sample_id
			  AND p.ties = 1
			  AND p.position::text = substring(sr.name FROM '^reads_([12])[.]')
			  AND sr.upload IS DISTINCT FROM p.upload_id
			  AND (
			  	sr.upload IS NULL
			  	OR EXISTS (
			  		SELECT 1 FROM public.sample_reads AS other
			  		WHERE other.upload = sr.upload AND other.id <> sr.id
			  	)
			  )
		`;

		if (repaired.count === 0) {
			return total;
		}

		total += repaired.count;
	}
}

/**
 * Make `sample_reads` agree with `sample_uploads`, and report what is left.
 *
 * Only a claim in `sample_uploads` justifies changing a read's upload. Two reads
 * that share an upload with no claim to separate them are reported, because
 * clearing either one would lose the record of where it came from.
 *
 * An unfinished sample has no reads yet, so its claims are not reported. A read
 * with no upload and no claim is valid: its source was never recorded.
 */
async function audit({ client, signal, report }: DataMigrationArgs) {
	signal.throwIfAborted();
	return client.begin(async function auditTransaction(sql) {
		// Finalize marks a sample ready and writes its reads in one transaction.
		// The lock waits for one in progress, so no ready sample is seen without
		// its reads.
		await sql`SET LOCAL lock_timeout = '5s'`;
		await sql`LOCK TABLE public.sample_reads IN SHARE ROW EXCLUSIVE MODE`;

		const sampleIdsRepaired = await repairSampleIds(sql);
		const uploadsRepaired = await repairUploads(sql, signal);

		const unresolved = await sql<
			{ id: number; sample: string; sampleId: string | null }[]
		>`
			SELECT sr.id, sr.sample, k.sample_id::text AS "sampleId"
			FROM public.sample_reads AS sr
			LEFT JOIN (${sampleKeys(sql)}) AS k ON k.key = sr.sample
			WHERE sr.sample_id IS NULL
			ORDER BY sr.id
		`;

		for (const read of unresolved) {
			report(
				read.sampleId === null
					? {
							code: "unknown_read_sample",
							subject: `sample-read:${read.id}`,
							detail: { sample: read.sample },
						}
					: {
							code: "duplicate_read_name",
							subject: `sample-read:${read.id}`,
							detail: { sampleId: read.sampleId },
						},
			);
		}

		signal.throwIfAborted();

		const shared = await sql<{ upload: number; readIds: number[] }[]>`
			SELECT upload, array_agg(id ORDER BY id) AS "readIds"
			FROM public.sample_reads
			WHERE upload IS NOT NULL
			GROUP BY upload
			HAVING count(*) > 1
			ORDER BY upload
		`;

		for (const { upload, readIds } of shared) {
			report({
				code: "shared_upload",
				subject: `upload:${upload}`,
				detail: { readIds },
			});
		}

		signal.throwIfAborted();

		const unmatched = await sql<
			{ id: string; sampleId: string; uploadId: number }[]
		>`
			SELECT
				c.id::text AS id,
				c.sample_id::text AS "sampleId",
				c.upload_id AS "uploadId"
			FROM (${sampleClaims(sql)}) AS c
			JOIN public.legacy_samples AS s ON s.id = c.sample_id
			WHERE s.ready
			  AND NOT EXISTS (
			  	SELECT 1 FROM public.sample_reads AS sr
			  	WHERE sr.sample_id = c.sample_id AND sr.upload = c.upload_id
			  )
			ORDER BY c.id
		`;

		for (const { id, sampleId, uploadId } of unmatched) {
			report({
				code: "unmatched_sample_upload",
				subject: `sample-upload:${id}`,
				detail: { sampleId, uploadId },
			});
		}

		return {
			sampleIdsRepaired,
			uploadsRepaired,
			unresolvedReads: unresolved.length,
			sharedUploads: shared.length,
			unmatchedSampleUploads: unmatched.length,
		};
	});
}

/** Audit paired with the unique constraint on `sample_reads.upload`. */
export const sampleReadUploads = defineAudit({
	key: "sample_read_uploads",
	version: 1,
	migrationTag: "0063_enforce_sample_read_upload_uniqueness",
	kind: "audit",
	description: "link each sample read to its sample and its own upload",
	run: audit,
});
