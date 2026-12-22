import { type DataMigrationArgs, defineAudit } from "../define";

/**
 * Point every sample, subtraction, and banner without an owner at the `unknown`
 * principal.
 *
 * The principal is looked up instead of assumed, because its id differs between
 * databases.
 */
async function audit({ client, signal }: DataMigrationArgs) {
	signal.throwIfAborted();
	return client.begin(async function auditTransaction(sql) {
		const [unknown] = await sql<{ id: number }[]>`
			SELECT id FROM public.users
			WHERE username = 'unknown' AND kind = 'unknown'
		`;

		if (!unknown) {
			throw new Error("the unknown principal is missing");
		}

		const samples = await sql`
			UPDATE public.legacy_samples SET user_id = ${unknown.id}
			WHERE user_id IS NULL
		`;
		signal.throwIfAborted();

		const subtractions = await sql`
			UPDATE public.subtractions SET user_id = ${unknown.id}
			WHERE user_id IS NULL
		`;
		signal.throwIfAborted();

		const banners = await sql`
			UPDATE public.banners SET user_id = ${unknown.id}
			WHERE user_id IS NULL
		`;

		return {
			samples: samples.count,
			subtractions: subtractions.count,
			banners: banners.count,
		};
	});
}

/** Audit paired with making the owner columns of these tables `NOT NULL`. */
export const ownerlessRows = defineAudit({
	key: "ownerless_rows",
	version: 1,
	migrationTag: "0061_require_owners",
	kind: "audit",
	description: "attribute ownerless rows to the unknown principal",
	run: audit,
});
