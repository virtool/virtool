import type { Permissions } from "./permissions";
import type { RestrictedSetup } from "./setup";
import type { UserKind } from "./users";

/** A human authorized for ordinary application access by a browser session. */
export type BrowserPrincipal = {
	kind: "browser";
	userId: number;
	/** Username, for attribution only; never an authorization input. */
	username: string;
	/** Stable session-row identifier; never the bearer token. */
	sessionId: number;
	/** Immutable time at which this browser session was created. */
	createdAt: Date;
};

/**
 * A signed-in human restricted to enrolling TOTP or a passkey by the `required`
 * MFA policy.
 */
export type MfaEnrollmentPrincipal = {
	kind: "mfa_enrollment";
	userId: number;
	/** Username, for attribution only; never an authorization input. */
	username: string;
	/** Stable session-row identifier; never the bearer token. */
	sessionId: number;
	/** Immutable time at which this browser session was created. */
	createdAt: Date;
};

/**
 * A signed-in human restricted to replacing a password that breaks the
 * password policy.
 */
export type PasswordChangePrincipal = {
	kind: "password_change";
	userId: number;
	/** Username, for attribution only; never an authorization input. */
	username: string;
	/** Stable session-row identifier; never the bearer token. */
	sessionId: number;
	/** Immutable time at which this browser session was created. */
	createdAt: Date;
};

/** A machine caller authenticated by a Virtool API key. */
export type ApiKeyPrincipal = {
	kind: "api_key";
	userId: number;
	/** Username, for attribution only; never an authorization input. */
	username: string;
	/** Stable database identifier; never the key or its digest. */
	keyId: number;
	permissions: Permissions;
};

/** A browser restricted to completing one setup transition. */
export type SetupPrincipal = RestrictedSetup & {
	kind: "setup";
};

/** A principal accepted by ordinary Virtool authorization policies. */
export type AuthenticatedPrincipal = BrowserPrincipal | ApiKeyPrincipal;

/** A principal backed by a Better Auth browser session. */
export type BrowserSessionPrincipal =
	BrowserPrincipal | MfaEnrollmentPrincipal | PasswordChangePrincipal;

/** Any credential resolved by the web authentication boundary. */
export type AuthenticationPrincipal =
	BrowserSessionPrincipal | ApiKeyPrincipal | SetupPrincipal;

/** Whether a principal has ordinary browser-session authority. */
export function isBrowserPrincipal(
	principal: AuthenticationPrincipal,
): principal is BrowserPrincipal {
	return principal.kind === "browser";
}

/** Whether a principal was authenticated by an API key. */
export function isApiKeyPrincipal(
	principal: AuthenticationPrincipal,
): principal is ApiKeyPrincipal {
	return principal.kind === "api_key";
}

/** Whether a principal must enroll in TOTP or add a passkey before ordinary access. */
export function isMfaEnrollmentPrincipal(
	principal: AuthenticationPrincipal,
): principal is MfaEnrollmentPrincipal {
	return principal.kind === "mfa_enrollment";
}

/** Whether a principal must replace their password before ordinary access. */
export function isPasswordChangePrincipal(
	principal: AuthenticationPrincipal,
): principal is PasswordChangePrincipal {
	return principal.kind === "password_change";
}

/** Whether a principal is restricted to one setup purpose. */
export function isSetupPrincipal(
	principal: AuthenticationPrincipal,
): principal is SetupPrincipal {
	return principal.kind === "setup";
}

/**
 * A way a principal proves who it is.
 *
 * `sign_in` covers every Better Auth path (password, passkey, and two-factor)
 * and the setup links that lead to one. `api_key` is a Virtool API key.
 */
export type AuthenticationMethod = "sign_in" | "api_key";

const AUTHENTICATION_METHODS: Record<
	UserKind,
	readonly AuthenticationMethod[]
> = {
	human: ["sign_in", "api_key"],
	service: ["api_key"],
	system: [],
	unknown: [],
};

/** Whether a principal of `kind` can authenticate with `method`. */
export function canAuthenticateWith(
	kind: UserKind,
	method: AuthenticationMethod,
): boolean {
	return AUTHENTICATION_METHODS[kind].includes(method);
}

/** The principal kinds that can authenticate with `method`, for a query filter. */
export function getAuthenticatingKinds(
	method: AuthenticationMethod,
): UserKind[] {
	return (Object.keys(AUTHENTICATION_METHODS) as UserKind[]).filter((kind) =>
		canAuthenticateWith(kind, method),
	);
}
