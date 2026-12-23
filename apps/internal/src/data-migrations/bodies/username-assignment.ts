import { type DataMigrationArgs, defineAudit } from "../define";

type Finding = {
	id: number;
	code: "pending_has_username" | "set_up_without_username";
};

async function audit({ client, signal, report }: DataMigrationArgs) {
	signal.throwIfAborted();

	const findings = await client<Finding[]>`
		SELECT id, CASE
			WHEN lifecycle_state = 'pending' THEN 'pending_has_username'
			ELSE 'set_up_without_username'
		END AS code
		FROM public.users
		WHERE (lifecycle_state = 'pending') <> (username IS NULL)
		ORDER BY id
	`;

	for (const { code, id } of findings) {
		report({ code, subject: `user:${id}` });
	}

	return { findings: findings.length };
}

/**
 * Audit paired with the migration that requires a username for every set-up
 * account and drops `handle`.
 *
 * It repairs nothing. While it fails, `handle` still exists, so an operator can
 * read the name of a reported user.
 */
export const usernameAssignment = defineAudit({
	key: "username_assignment",
	version: 1,
	migrationTag: "0068_drop_user_handle",
	kind: "audit",
	description: "check that exactly the set-up users have usernames",
	run: audit,
});
