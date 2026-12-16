import { type DataMigrationArgs, defineAudit } from "../define";

type Removed = {
	consumed: number;
	abandoned: number;
};

/**
 * Remove each reserved upload that no `sample_uploads` row claims.
 *
 * Upload lists hide claimed uploads by `sample_uploads` after this pair, not by
 * `reserved`, so without this these rows would show again. Sample creation
 * reserves and claims in one transaction, so only old data has them. Either a
 * read still names the upload, and the row stays for provenance, or nothing
 * names it, and it is an abandoned creation. Both kinds are already hidden, and
 * a soft delete keeps them so. It writes `removed`, `removed_at`, and
 * `deleted_at`, as every soft delete does while both forms are read.
 *
 * Their objects stay in storage: a body has no storage backend. The update
 * skips deleted rows, so a retry repeats nothing.
 */
async function audit({ client, signal }: DataMigrationArgs) {
	signal.throwIfAborted();
	const [removed] = await client<Removed[]>`
		WITH removed AS (
			UPDATE public.uploads AS u
			SET removed = true, removed_at = now(), deleted_at = now()
			WHERE u.reserved IS TRUE
			  AND u.removed IS FALSE
			  AND u.deleted_at IS NULL
			  AND NOT EXISTS (
			  	SELECT 1 FROM public.sample_uploads AS su WHERE su.upload_id = u.id
			  )
			RETURNING u.id
		)
		SELECT
			count(*) FILTER (WHERE EXISTS (
				SELECT 1 FROM public.sample_reads AS sr WHERE sr.upload = removed.id
			))::integer AS consumed,
			count(*) FILTER (WHERE NOT EXISTS (
				SELECT 1 FROM public.sample_reads AS sr WHERE sr.upload = removed.id
			))::integer AS abandoned
		FROM removed
	`;

	return {
		consumedUploadsRemoved: removed?.consumed ?? 0,
		abandonedUploadsRemoved: removed?.abandoned ?? 0,
	};
}

/** Audit paired with the switch from `reserved` to `sample_uploads` claims. */
export const uploadClaims = defineAudit({
	key: "upload_claims",
	version: 1,
	migrationTag: "0055_audit_upload_claims",
	kind: "audit",
	description: "remove reserved uploads that no sample claims",
	run: audit,
});
