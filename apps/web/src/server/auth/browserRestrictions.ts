import { createServerOnlyFn } from "@tanstack/react-start";
import {
	AUTH_BASE_PATH,
	type BrowserSessionPrincipal,
	MFA_ENROLLMENT_REQUIRED_ERROR_NAME,
	PASSWORD_CHANGE_REQUIRED_ERROR_NAME,
} from "@virtool/contracts";
import type { ResolvedBrowserSession } from "@virtool/data/auth/session";
import { RECENT_AUTHENTICATION_PATH } from "./recentAuthenticationChallenge";

/** The one task to which a signed-in user is restricted. */
export type BrowserRestriction = Exclude<
	BrowserSessionPrincipal["kind"],
	"browser"
>;

/** What a restricted user can reach, and how everything else refuses them. */
type BrowserRestrictionRule = {
	/** The Better Auth paths that stay reachable. */
	authPaths: ReadonlySet<string>;
	/** The code in the Better Auth handler's 403 body. */
	code: string;
	/** The name that the client reads from a server function's error. */
	errorName: string;
	/** Load the server functions that stay reachable. */
	loadServerFns: () => Promise<ReadonlyArray<{ url: string }>>;
	message: string;
};

/**
 * The rule for each restriction.
 *
 * Server functions load lazily behind `createServerOnlyFn`, because `start.ts`
 * reaches this module and is part of the browser graph.
 */
export const BROWSER_RESTRICTION_RULES: Record<
	BrowserRestriction,
	BrowserRestrictionRule
> = {
	password_change: {
		authPaths: new Set(),
		code: "PASSWORD_CHANGE_REQUIRED",
		errorName: PASSWORD_CHANGE_REQUIRED_ERROR_NAME,
		loadServerFns: createServerOnlyFn(async () => {
			const { passwordChangeEndpoints } = await import("./setupExceptions");
			return passwordChangeEndpoints;
		}),
		message: "Password change required",
	},
	mfa_enrollment: {
		// Enrollment is Better Auth's own `enable` then `verify-totp`, or a passkey
		// registration. Confirmed TOTP or a stored passkey lifts the restriction on
		// the next request. Registration needs a fresh session, so the challenge
		// that renews a stale one is reachable too.
		authPaths: new Set([
			`${AUTH_BASE_PATH}/two-factor/enable`,
			`${AUTH_BASE_PATH}/two-factor/verify-totp`,
			`${AUTH_BASE_PATH}/passkey/generate-register-options`,
			`${AUTH_BASE_PATH}/passkey/verify-registration`,
			`${AUTH_BASE_PATH}${RECENT_AUTHENTICATION_PATH}`,
		]),
		code: "MFA_ENROLLMENT_REQUIRED",
		errorName: MFA_ENROLLMENT_REQUIRED_ERROR_NAME,
		loadServerFns: createServerOnlyFn(async () => {
			const { mfaEnrollmentEndpoints } = await import(
				"./mfaEnrollmentExceptions"
			);
			return mfaEnrollmentEndpoints;
		}),
		message: "MFA enrollment required",
	},
};

/** Thrown when a restricted user asks for something outside their restriction. */
export class BrowserRestrictionError extends Error {
	constructor(restriction: BrowserRestriction) {
		const { errorName, message } = BROWSER_RESTRICTION_RULES[restriction];
		super(message);
		this.name = errorName;
	}
}

/**
 * Get the restriction that applies to a signed-in user, or `null` for none.
 *
 * This is the only place that orders the restrictions.
 */
export function getBrowserRestriction({
	mfaEnrollmentRequired,
	passwordChangeRequired,
}: Pick<
	ResolvedBrowserSession,
	"mfaEnrollmentRequired" | "passwordChangeRequired"
>): BrowserRestriction | null {
	// The password comes first, because TOTP enrollment asks for it.
	if (passwordChangeRequired) {
		return "password_change";
	}
	if (mfaEnrollmentRequired) {
		return "mfa_enrollment";
	}
	return null;
}

/** Get the restriction that a Better Auth handler's error code names. */
export function getBrowserRestrictionByCode(
	code: string | undefined,
): BrowserRestriction | null {
	const restrictions = Object.keys(
		BROWSER_RESTRICTION_RULES,
	) as BrowserRestriction[];
	return (
		restrictions.find(
			(restriction) => BROWSER_RESTRICTION_RULES[restriction].code === code,
		) ?? null
	);
}
