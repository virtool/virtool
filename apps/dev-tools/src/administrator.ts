import { parseArgs } from "node:util";
import { normalizeEmail, normalizeUsername } from "@virtool/contracts";
import {
	type AccountCredentials,
	checkAccountCredentials,
} from "@virtool/contracts/accountCredentials";
import { createKeyring } from "@virtool/data/crypto/keyring";
import { createDb, type Db } from "@virtool/data/db/pg";
import { users } from "@virtool/data/db/schema/users";
import { createEmitter } from "@virtool/data/events/emit";
import { getSettings } from "@virtool/data/settings/data";
import {
	createFirstAdministrator,
	FirstAdministratorExistsError,
} from "@virtool/data/users/data";
import { resolveFileBacked } from "@virtool/env";
import { createLogger } from "@virtool/logger";
import { z } from "zod";

/** The outcome of an attempt to create the first administrator. */
export type CreateAdministratorResult =
	| { status: "created"; userId: number }
	| { status: "exists" };

const AdministratorEnv = z.object({
	VT_POSTGRES_URL: z.string().url(),
});

/**
 * Create a full administrator when the instance has no users.
 *
 * An instance that already has a user is left unchanged, so this can run each
 * time an environment starts. The credentials are checked only when no user
 * exists, so a setting that is not valid cannot stop an environment that has
 * users.
 */
export async function createAdministrator(
	db: Db,
	input: AccountCredentials,
): Promise<CreateAdministratorResult> {
	const [anyUser] = await db.select({ id: users.id }).from(users).limit(1);
	if (anyUser) {
		return { status: "exists" };
	}
	const { minimumPasswordLength } = await getSettings(db);
	checkAccountCredentials(input, minimumPasswordLength);
	const email = normalizeEmail(input.email);
	const username = normalizeUsername(input.username);

	try {
		const { user } = await createFirstAdministrator(db, {
			deliveryAvailable: false,
			email,
			getVerificationUrl: () => "",
			keyring: createKeyring(undefined, undefined),
			// Dev-tools has no changelog of its own, so the administrator starts
			// with every post unread.
			lastSeenChangelogAt: new Date(0),
			password: input.password,
			username,
		});
		return { status: "created", userId: user.id };
	} catch (err) {
		if (err instanceof FirstAdministratorExistsError) {
			return { status: "exists" };
		}
		throw err;
	}
}

/**
 * Read the `create administrator` options from `argv`.
 *
 * Give each value in the `--name=value` form. In the `--name value` form,
 * `parseArgs` rejects a value that starts with `-`.
 */
export function parseAdministratorArgs(argv: string[]): AccountCredentials {
	const { values } = parseArgs({
		args: argv,
		options: {
			email: { type: "string" },
			password: { type: "string" },
			username: { type: "string" },
		},
		strict: true,
	});
	if (!values.username || !values.email || !values.password) {
		throw new Error(
			"create administrator requires --username, --email, and --password",
		);
	}
	return {
		email: values.email,
		password: values.password,
		username: values.username,
	};
}

/** Run `create administrator --username=<username> --email=<email> --password=<password>`. */
export async function startCreateAdministrator(argv: string[]): Promise<void> {
	const credentials = parseAdministratorArgs(argv);
	const env = AdministratorEnv.parse(
		resolveFileBacked(Object.keys(AdministratorEnv.shape), process.env),
	);
	const logger = createLogger({ name: "dev-tools" });
	const { client, db } = createDb(
		{ postgresPoolMax: 1, postgresUrl: env.VT_POSTGRES_URL },
		"dev-tools",
	);
	createEmitter({ client, logger });

	try {
		const result = await createAdministrator(db, credentials);
		logger.info(
			{ username: normalizeUsername(credentials.username), ...result },
			result.status === "created"
				? "created administrator"
				: "skipped administrator because users exist",
		);
	} finally {
		await client.end();
	}
}
