import {
	challengeRecentAuthenticationFn,
	getRecentAuthenticationMethodsFn,
	getRecentAuthenticationRemainingFn,
} from "./recentAuthentication";

/**
 * Every server function reachable while the `required` MFA policy restricts a
 * signed-in user to enrollment.
 *
 * Passkey registration needs a fresh session, and the policy can restrict a
 * session that is already stale. These functions let its holder confirm their
 * identity.
 *
 * The global authentication middleware refuses a restricted user anything
 * absent from here before the function's own policy runs. A function listed
 * here must also declare `authenticatedOrEnrolling()`, because every other
 * policy refuses a restricted user too.
 */
export const mfaEnrollmentEndpoints: ReadonlyArray<{ url: string }> = [
	challengeRecentAuthenticationFn,
	getRecentAuthenticationMethodsFn,
	getRecentAuthenticationRemainingFn,
];
