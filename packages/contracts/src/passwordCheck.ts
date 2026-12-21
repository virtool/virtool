import { COMMON_PASSWORD_LIST } from "./commonPasswordList";
import { CommonPasswordError, checkPasswordLength } from "./passwordPolicy";

// The list is several hundred kilobytes, which is why this module is a
// server-only subpath and the forms leave the check to the server.
const COMMON_PASSWORDS = new Set(COMMON_PASSWORD_LIST.split("\n"));

/**
 * Check a password being set against the password policy.
 *
 * Throws `PasswordTooShortError` if it is shorter than `minimum`, or
 * `CommonPasswordError` if it is in the common-password list in any case. There
 * are no composition rules, and every character, including a space, counts.
 */
export function checkNewPassword(password: string, minimum: number): void {
	checkPasswordLength(password, minimum);

	if (COMMON_PASSWORDS.has(password.toLowerCase())) {
		throw new CommonPasswordError();
	}
}
