import { type DataMigrationArgs, defineAudit } from "../define";

/**
 * Set the state of each upload that has none from its `ready` flag.
 *
 * The preceding migration's trigger sets the state of every row that a server
 * inserts or finalizes from then on, so no new row can be missed. A row that is
 * finalized while this waits for it already has a state and is skipped.
 */
async function audit({ client, signal }: DataMigrationArgs) {
	signal.throwIfAborted();

	const backfilled = await client`
		UPDATE public.uploads
		SET state = CASE WHEN ready THEN 'ready' ELSE 'uploading' END
		WHERE state IS NULL
	`;

	return { backfilled: backfilled.count };
}

/** Backfill paired with the migration that requires every upload to have a state. */
export const uploadState = defineAudit({
	key: "upload_state",
	version: 1,
	migrationTag: "0070_require_upload_state",
	kind: "audit",
	description: "set the state of existing uploads from their ready flag",
	run: audit,
});
