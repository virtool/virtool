import { type DataMigrationArgs, defineAudit } from "../define";

/** A seeded principal, frozen at 0058 rather than read from the contracts. */
type Seed = { username: string; kind: "system" | "unknown" };

const SEEDS: Seed[] = [
	{ username: "unknown", kind: "unknown" },
	{ username: "virtool", kind: "system" },
];

async function audit({ client, logger, signal }: DataMigrationArgs) {
	signal.throwIfAborted();
	return client.begin(async function auditTransaction(sql) {
		// Keep the seeded usernames from being taken or given a credential between
		// the scan and the writes.
		await sql`SET LOCAL lock_timeout = '5s'`;
		await sql`LOCK TABLE public.users IN SHARE ROW EXCLUSIVE MODE`;

		let converted = 0;
		let inserted = 0;

		for (const seed of SEEDS) {
			signal.throwIfAborted();

			// A pending row has no username, so a matched row already satisfies
			// the principal's lifecycle rule.
			const [row] = await sql<{ id: number }[]>`
				UPDATE public.users
				SET kind = ${seed.kind},
					active = true,
					password = NULL,
					last_password_change = NULL,
					two_factor_enabled = NULL,
					administrator_role = NULL,
					updated_at = timezone('utc', now())
				WHERE username = ${seed.username}
				RETURNING id
			`;

			if (!row) {
				await sql`
					INSERT INTO public.users (active, email, kind, username, settings)
					VALUES (true, '', ${seed.kind}, ${seed.username}, '{}'::jsonb)
				`;
				inserted += 1;
				continue;
			}

			// A principal never signs in or holds permissions, so everything that
			// lets a person act as the row goes.
			await Promise.all([
				sql`DELETE FROM public.auth_accounts WHERE user_id = ${row.id}`,
				sql`DELETE FROM public.auth_sessions WHERE user_id = ${row.id}`,
				sql`DELETE FROM public.auth_passkeys WHERE user_id = ${row.id}`,
				sql`DELETE FROM public.auth_two_factors WHERE user_id = ${row.id}`,
				sql`DELETE FROM public.setup_tokens WHERE user_id = ${row.id}`,
				sql`DELETE FROM public.setup_sessions WHERE user_id = ${row.id}`,
				sql`DELETE FROM public.api_keys WHERE user_id = ${row.id}`,
				sql`DELETE FROM public.user_groups WHERE user_id = ${row.id}`,
			]);

			logger.info(
				{ userId: row.id, username: seed.username, kind: seed.kind },
				"converted existing user to principal",
			);
			converted += 1;
		}

		return { converted, inserted };
	});
}

/**
 * Seed the `unknown` and `virtool` principals, paired with the migration that
 * follows the one adding `users.kind`.
 *
 * A row from an earlier release that already holds either username becomes the
 * principal and keeps its id. Its credentials, sessions, setup tokens and
 * sessions, API keys, administrator role, and groups are removed.
 */
export const principalSeed = defineAudit({
	key: "principal_seed",
	version: 1,
	migrationTag: "0058_seed_principals",
	kind: "audit",
	description: "seed the unknown and virtool principals",
	run: audit,
});
