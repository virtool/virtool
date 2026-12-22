import { PasswordPolicyError } from "@virtool/contracts";
import { checkNewPassword } from "@virtool/contracts/passwordCheck";
import type { Db } from "@virtool/data/db/pg";
import { getSettings } from "@virtool/data/settings/data";

/**
 * Check a password being set against the instance's password policy, throwing
 * a `PasswordPolicyError` if it is too short or too common.
 *
 * Every path that sets a password goes through this rather than through the zod
 * validators. A validator runs before its handler with no database handle, so it
 * cannot read the configured minimum. Each handler maps `PasswordPolicyError` to
 * a 400 carrying the message.
 */
export async function checkConfiguredPassword(
	db: Db,
	password: string,
): Promise<void> {
	const { minimumPasswordLength } = await getSettings(db);
	checkNewPassword(password, minimumPasswordLength);
}

/** Whether a password obeys the instance's current password policy. */
export async function isPasswordAllowed(
	db: Db,
	password: string,
): Promise<boolean> {
	try {
		await checkConfiguredPassword(db, password);
		return true;
	} catch (err) {
		if (err instanceof PasswordPolicyError) {
			return false;
		}
		throw err;
	}
}
