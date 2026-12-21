import { type DataMigrationArgs, defineAudit } from "../define";
import { sampleClaims } from "./sample-read-uploads";

/**
 * Move the last state that only `uploads.removed` and `sample_uploads` hold to
 * `uploads.deleted_at` and `sample_reads`.
 *
 * An unfinished sample from before samples were created with pending reads has
 * only `sample_uploads` rows. It gets the pending reads that sample creation
 * writes now, including a sample whose job failed: without them its uploads
 * would show as unclaimed.
 *
 * A claim that still matches no read is reported, because its upload would lose
 * the claim. A claim whose sample no longer exists is ignored, which releases
 * the upload.
 */
async function audit({ client, signal, report }: DataMigrationArgs) {
	signal.throwIfAborted();
	return client.begin(async function auditTransaction(sql) {
		// Finalize inserts a read that has no pending row. The lock stops it from
		// inserting one between the check and the insert below.
		await sql`SET LOCAL lock_timeout = '5s'`;
		await sql`LOCK TABLE public.sample_reads IN SHARE ROW EXCLUSIVE MODE`;

		const deleted = await sql`
			UPDATE public.uploads
			SET deleted_at = COALESCE(removed_at, timezone('utc', now()))
			WHERE removed AND deleted_at IS NULL
		`;

		signal.throwIfAborted();

		const pending = await sql`
			INSERT INTO public.sample_reads
				(sample, sample_id, name, name_on_disk, upload)
			SELECT c.sample_id::text, c.sample_id, c.name, c.name, c.upload_id
			FROM (
				SELECT
					sample_id,
					upload_id,
					'reads_' || row_number() OVER (
						PARTITION BY sample_id ORDER BY index, id
					) || '.fq.gz' AS name
				FROM (${sampleClaims(sql)}) AS claims
			) AS c
			JOIN public.legacy_samples AS s ON s.id = c.sample_id
			WHERE NOT s.ready
			  AND c.name IN ('reads_1.fq.gz', 'reads_2.fq.gz')
			  AND NOT EXISTS (
			  	SELECT 1 FROM public.sample_reads AS sr
			  	WHERE sr.upload = c.upload_id
			  	   OR (sr.sample_id = c.sample_id AND sr.name = c.name)
			  	   OR (sr.sample = c.sample_id::text AND sr.name = c.name)
			  )
		`;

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
			WHERE NOT EXISTS (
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
			uploadsMarkedDeleted: deleted.count,
			pendingReadsCreated: pending.count,
			unmatchedSampleUploads: unmatched.length,
		};
	});
}

/** Audit paired with the end of `sample_uploads` and the old upload columns. */
export const retiredUploadState = defineAudit({
	key: "retired_upload_state",
	version: 1,
	migrationTag: "0064_retire_sample_uploads",
	kind: "audit",
	description: "move upload deletions and sample claims to their new columns",
	run: audit,
});
