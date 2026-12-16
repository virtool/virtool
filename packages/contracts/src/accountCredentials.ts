import { INVALID_EMAIL_MESSAGE, isValidEmail } from "./emailAddress";
import { checkNewPassword } from "./passwordCheck";
import {
	getReservedUsernameMessage,
	INVALID_USERNAME_MESSAGE,
	isReservedUsername,
	isValidUsername,
	normalizeUsername,
} from "./username";

/** The username, email, and password for a new account. */
export type AccountCredentials = {
	email: string;
	username: string;
	password: string;
};

/**
 * Check new account credentials against the username, email, and password
 * rules.
 *
 * Server-only, because the password rules include the common-password list.
 *
 * The username is checked in its normalized form, so the caller may pass it in
 * any case. Throws an `Error` with a message that a form can show to the user.
 */
export function checkAccountCredentials(
	credentials: AccountCredentials,
	minimumPasswordLength: number,
): void {
	const username = normalizeUsername(credentials.username);
	if (!isValidUsername(username)) {
		throw new Error(INVALID_USERNAME_MESSAGE);
	}
	if (isReservedUsername(username)) {
		throw new Error(getReservedUsernameMessage(username));
	}
	if (!isValidEmail(credentials.email)) {
		throw new Error(INVALID_EMAIL_MESSAGE);
	}
	checkNewPassword(credentials.password, minimumPasswordLength);
}
