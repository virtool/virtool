import { type DataMigrationArgs, defineAudit } from "../define";
import { sampleClaims } from "./sample-read-uploads";

/**
 * Report state that only `uploads.removed` and `sample_uploads` hold, because
 * the paired migration drops them.
 *
 * `retired_upload_state` already moved this state, but a server from an earlier
 * release can write more of it after that audit passes. This audit repairs
 * nothing: servers now ignore the old state, so an upload that it marks as
 * removed can be in use again.
 *
 * A claim whose sample no longer exists is ignored. Sample deletion leaves its
 * `sample_uploads` rows in place.
 */
async function audit({ client, signal, report }: DataMigrationArgs) {
	signal.throwIfAborted();

	const undated = await client<{ id: number }[]>`
		SELECT id FROM public.uploads
		WHERE removed AND deleted_at IS NULL
		ORDER BY id
	`;

	for (const { id } of undated) {
		report({
			code: "removed_upload_not_deleted",
			subject: `upload:${id}`,
			detail: {},
		});
	}

	signal.throwIfAborted();

	const unmatched = await client.begin(
		(sql) => sql<{ id: string; sampleId: string; uploadId: number }[]>`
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
		`,
	);

	for (const { id, sampleId, uploadId } of unmatched) {
		report({
			code: "unmatched_sample_upload",
			subject: `sample-upload:${id}`,
			detail: { sampleId, uploadId },
		});
	}

	return {
		removedUploadsNotDeleted: undated.length,
		unmatchedSampleUploads: unmatched.length,
	};
}

/** Audit paired with the drop of `sample_uploads` and the old upload columns. */
export const droppedUploadState = defineAudit({
	key: "dropped_upload_state",
	version: 1,
	migrationTag: "0066_drop_sample_uploads",
	kind: "audit",
	description: "check that no upload state is lost with the old columns",
	run: audit,
});
