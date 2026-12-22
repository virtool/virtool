/**
 * The password length rule. The forms need the same rule the server enforces —
 * and the same message — or a password that passes client validation gets
 * rejected on submit with different wording.
 */

/**
 * The minimum length applied when the configured value isn't available.
 *
 * The unauthenticated forms render before their policy query resolves, and the
 * settings row may not exist at all on a database nothing has booted against.
 * Both fall back to this, which is why `DEFAULT_SETTINGS` seeds it.
 *
 * NIST SP 800-63B asks for 15 characters when a password is the only factor,
 * and two-factor authentication is optional by default.
 */
export const DEFAULT_MINIMUM_PASSWORD_LENGTH = 15;

/** The lowest minimum length an administrator can set. */
export const MINIMUM_PASSWORD_LENGTH_FLOOR = 8;

/**
 * The highest minimum length an administrator can set.
 *
 * Every password of up to 64 characters must be acceptable, so a minimum above
 * that would refuse passwords the policy promises to accept.
 */
export const MINIMUM_PASSWORD_LENGTH_CEILING = 64;

/** The message shown when a password is in the common-password list. */
export const COMMON_PASSWORD_MESSAGE =
	"This password is too common. Choose a different one.";

/**
 * Raised when a password being set breaks the password policy. Its message can
 * be shown to the user.
 */
export class PasswordPolicyError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "PasswordPolicyError";
	}
}

/** Raised when a password being set is shorter than the configured minimum. */
export class PasswordTooShortError extends PasswordPolicyError {
	constructor(readonly minimum: number) {
		super(formatMinimumPasswordLengthMessage(minimum));
		this.name = "PasswordTooShortError";
	}
}

/** Raised when a password being set is in the common-password list. */
export class CommonPasswordError extends PasswordPolicyError {
	constructor() {
		super(COMMON_PASSWORD_MESSAGE);
		this.name = "CommonPasswordError";
	}
}

/** Build the message shown when a password is too short. */
export function formatMinimumPasswordLengthMessage(minimum: number): string {
	return `Password must have at least ${minimum} characters.`;
}

/**
 * Check a password being set against the configured minimum length.
 *
 * Not applied at login: a user whose stored password predates the current
 * minimum must still be able to authenticate, or they could never reach the
 * account security form that can replace it.
 */
export function checkPasswordLength(password: string, minimum: number): void {
	if (password.length < minimum) {
		throw new PasswordTooShortError(minimum);
	}
}
