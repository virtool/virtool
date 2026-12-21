/** The characters a stored username may contain. */
const USERNAME_PATTERN = /^[a-z0-9_.]+$/;

/** The fewest characters a username may have. */
export const USERNAME_MIN_LENGTH = 3;

/** The most characters a username may have. */
export const USERNAME_MAX_LENGTH = 30;

/** The username of the principal that holds lost attribution. */
export const UNKNOWN_PRINCIPAL_USERNAME = "unknown";

/** The username of the system principal that acts for Virtool itself. */
export const SYSTEM_PRINCIPAL_USERNAME = "virtool";

/** The usernames of the seeded principals, which no account may take. */
const RESERVED_USERNAMES: ReadonlySet<string> = new Set([
	UNKNOWN_PRINCIPAL_USERNAME,
	SYSTEM_PRINCIPAL_USERNAME,
]);

/** The message shown when a username does not have a valid shape. */
export const INVALID_USERNAME_MESSAGE = `Username must have ${USERNAME_MIN_LENGTH} to ${USERNAME_MAX_LENGTH} characters, and use only letters, numbers, and _ .`;

/** Get the message shown when a user tries to take a reserved username. */
export function getReservedUsernameMessage(username: string): string {
	return `Reserved username: ${normalizeUsername(username)}`;
}

/**
 * Fold a typed username to the form it is stored and compared in.
 *
 * Users type a username in any case. Every write and every lookup goes through
 * this, so `Ada` and `ada` are the same account.
 */
export function normalizeUsername(username: string): string {
	return username.trim().toLowerCase();
}

/** Report whether a normalized username has a shape that can be stored. */
export function isValidUsername(username: string): boolean {
	return (
		username.length >= USERNAME_MIN_LENGTH &&
		username.length <= USERNAME_MAX_LENGTH &&
		USERNAME_PATTERN.test(username)
	);
}

/**
 * Report whether a username, in any case, can be mistaken for a job's.
 *
 * Jobs use the same `Authorization` format with a `job-{id}` username, so API
 * key authentication refuses every username with this prefix.
 */
export function isJobUsername(username: string): boolean {
	return normalizeUsername(username).startsWith("job");
}

/** Report whether a username is reserved, in any case. */
export function isReservedUsername(username: string): boolean {
	return RESERVED_USERNAMES.has(normalizeUsername(username));
}
