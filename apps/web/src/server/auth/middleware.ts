import * as Sentry from "@sentry/tanstackstart-react";
import { createMiddleware, createServerOnlyFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import {
	type AuthenticatedPrincipal,
	type AuthenticationPrincipal,
	type BrowserPrincipal,
	type BrowserSessionPrincipal,
	FORBIDDEN_ERROR_NAME,
	isMfaEnrollmentPrincipal,
	isPasswordChangePrincipal,
	isSetupPrincipal,
	type MfaEnrollmentPrincipal,
	type SetupPrincipal,
	UNAUTHORIZED_ERROR_NAME,
} from "@virtool/contracts";
import { db } from "../composition";
import {
	MfaEnrollmentRequiredError,
	PasswordChangeRequiredError,
	resolveRestrictedSetup,
	SetupRequiredError,
} from "./restricted";
import {
	parseBasicAuthHeader,
	verifyApiKey,
	verifyBrowserPrincipal,
} from "./verify";

/** Thrown by the auth middleware when a request has no valid session. */
export class UnauthorizedError extends Error {
	constructor() {
		super("Unauthorized");
		this.name = UNAUTHORIZED_ERROR_NAME;
	}
}

/** Thrown when the session user lacks the required administrator role. */
export class ForbiddenError extends Error {
	constructor() {
		super("Forbidden");
		this.name = FORBIDDEN_ERROR_NAME;
	}
}

/**
 * Resolve the session for the active server-function request or reject with
 * `UnauthorizedError`.
 *
 * Handlers do **not** call this. They read `context.principal`, which their policy
 * put there; calling this in a handler buys a second Postgres lookup for a
 * session that has already been resolved.
 *
 * A restricted setup credential resolves to nothing here because it is not an
 * application session. Only Better Auth sessions resolve.
 */
// createServerOnlyFn keeps the getRequest / db / verification references
// behind a server boundary so import-protection doesn't pin
// @tanstack/react-start/server in the client graph via start.ts.
export const requireBrowserPrincipal = createServerOnlyFn(
	async (): Promise<BrowserPrincipal> => {
		const principal = await requireBrowserSessionPrincipal();
		if (isMfaEnrollmentPrincipal(principal)) {
			throw new MfaEnrollmentRequiredError();
		}
		return principal;
	},
);

/**
 * Resolve the session like `requireBrowserPrincipal`, but also accept a user
 * whom the MFA policy restricts to enrollment.
 */
export const requireBrowserSessionPrincipal = createServerOnlyFn(
	async (): Promise<BrowserPrincipal | MfaEnrollmentPrincipal> => {
		const principal = await verifyBrowserPrincipal(db, getRequest());
		if (!principal) {
			throw new UnauthorizedError();
		}
		if (isPasswordChangePrincipal(principal)) {
			throw new PasswordChangeRequiredError();
		}
		return principal;
	},
);

// The global middleware also checks restricted setup credentials before it can
// answer 401, so it needs a non-throwing browser-session lookup.
const resolveBrowserOrNull = createServerOnlyFn(async () =>
	verifyBrowserPrincipal(db, getRequest()),
);

/** Attribute a resolved credential without exposing its bearer secret. */
export function attributePrincipal(principal: AuthenticationPrincipal): void {
	Sentry.setUser(
		isSetupPrincipal(principal)
			? { id: principal.userId }
			: { id: principal.userId, username: principal.username },
	);
	Sentry.setContext("credential", {
		kind: principal.kind,
		id: principal.kind === "api_key" ? principal.keyId : principal.sessionId,
	});
}

function clearPrincipalAttribution(): void {
	Sentry.setUser(null);
	Sentry.setContext("credential", null);
}

/**
 * Resolve the identity behind a raw `Request` (used by `createFileRoute`
 * handlers outside the server-function async-local context). Returns a 401
 * `Response` on failure so the caller can `return` it directly.
 *
 * Either credential works: an HTTP Basic `Authorization` header carrying a user
 * username and API key, or a Better Auth session cookie. Raw routes are the only
 * endpoints a script can reach without the generated RPC client, so they are
 * where key authentication has to live; server functions stay cookie-only.
 *
 * A valid API key wins over a session cookie. Any other `Authorization` header
 * falls through to the cookie, because a reverse proxy that uses HTTP Basic
 * forwards its own credentials on every browser request. That fall-through is
 * why `isCsrfCandidate` checks a request that carries both.
 *
 * A restricted setup credential in the cookies changes nothing and never
 * could: neither branch here reads the setup cookies, so a restricted holder
 * gets the same 401 an anonymous caller gets from SSE,
 * uploads, downloads and every streamed file. `middleware.test.ts` pins it,
 * because "it happens not to look" is only a guarantee while nobody adds a
 * third branch.
 */
export const requireAuthenticatedRequest = createServerOnlyFn(
	async (request: Request): Promise<AuthenticatedPrincipal | Response> => {
		clearPrincipalAttribution();
		const header = request.headers.get("authorization");
		const credentials = header ? parseBasicAuthHeader(header) : null;
		const apiKey = credentials
			? await verifyApiKey(db, credentials.username, credentials.key)
			: null;
		const browser = apiKey ? null : await verifyBrowserPrincipal(db, request);
		const principal = apiKey ?? (browser?.kind === "browser" ? browser : null);

		if (!principal) {
			return new Response("Unauthorized", { status: 401 });
		}
		attributePrincipal(principal);
		return principal;
	},
);

/** Resolves the server functions exempt from global authentication. */
export type LoadAuthenticationExceptions = () => Promise<
	ReadonlyArray<{ url: string }>
>;

// A server function's `url` is the server-fn base with its id appended, and an
// id is base64url, so the last segment is the id `serverFnMeta` carries.
// `middleware.test.ts` pins that against the metadata Start actually hands the
// middleware.
export function serverFnIdFromUrl(url: string): string {
	return url.slice(url.lastIndexOf("/") + 1);
}

// The exception list holds server-function references, and reaching them means
// reaching their modules — which carry zod validators and the auth request
// layer. `start.ts` is part of the browser program (routeTree.gen.ts imports
// it), so importing the list eagerly would drag all of that into the eager
// client bundle. createServerOnlyFn strips this body client-side, so the import
// never appears in the browser graph at all.
const loadAuthenticationExceptions = createServerOnlyFn(
	async (): Promise<ReadonlyArray<{ url: string }>> => {
		const { authenticationExceptions } = await import("./exceptions");
		return authenticationExceptions;
	},
);

/**
 * What the global middleware hands downstream: exactly one resolved credential,
 * or neither for a function exempt from authentication.
 *
 * Both fields are always present, so a policy reads the one it cares about
 * without having to know which branch produced the context.
 */
export type AuthContext = {
	principal: BrowserSessionPrincipal | SetupPrincipal | null;
};

/** Resolves the server functions a restricted setup principal may call. */
export type LoadSetupEndpoints = () => Promise<
	ReadonlyArray<{ fn: { url: string } }>
>;

// Loaded the same way, and lazily for the same reason, as the authentication
// exceptions above.
const loadSetupEndpoints = createServerOnlyFn(
	async (): Promise<ReadonlyArray<{ fn: { url: string } }>> => {
		const { setupEndpoints } = await import("./setupExceptions");
		return setupEndpoints;
	},
);

const loadPasswordChangeEndpoints = createServerOnlyFn(
	async (): Promise<ReadonlyArray<{ url: string }>> => {
		const { passwordChangeEndpoints } = await import("./setupExceptions");
		return passwordChangeEndpoints;
	},
);

/** Resolves the server functions a user restricted to MFA enrollment may call. */
export type LoadMfaEnrollmentEndpoints = () => Promise<
	ReadonlyArray<{ url: string }>
>;

const loadMfaEnrollmentEndpoints = createServerOnlyFn(
	async (): Promise<ReadonlyArray<{ url: string }>> => {
		const { mfaEnrollmentEndpoints } = await import(
			"./mfaEnrollmentExceptions"
		);
		return mfaEnrollmentEndpoints;
	},
);

/**
 * Build the global server-function middleware that enforces authentication on
 * every server function except those in `./exceptions`. Resolved sessions are
 * exposed to downstream handlers as `context.principal`.
 *
 * Authentication is enforced here rather than by a `requireSession()` call in
 * each handler, because forgetting that call is silent — the function would
 * simply be publicly callable. Default-on with an explicit opt-out flips the
 * failure mode: forgetting to list a function in `./exceptions` produces a 401
 * the moment it is called, not a hole.
 *
 * This answers *who is calling*, never *what they may do*. That second question
 * belongs to a policy declared on the function itself (`./policy`).
 *
 * `loadExceptions` exists so tests can supply their own list; production passes
 * nothing and gets the real one.
 */
// Never identify the call from `getRequest()`. That is the *incoming* request,
// which is the function's own URL only for an RPC call from the browser: during
// SSR a server function is invoked in-process, so the incoming request is the
// page being rendered and no exception matches. `serverFnMeta` names the
// function on both paths.
export function createAuthenticationMiddleware(
	loadExceptions: LoadAuthenticationExceptions = loadAuthenticationExceptions,
	loadSetup: LoadSetupEndpoints = loadSetupEndpoints,
	loadMfaEnrollment: LoadMfaEnrollmentEndpoints = loadMfaEnrollmentEndpoints,
) {
	// Resolved on the first call and cached: the ids never change.
	let exceptionIds: Set<string> | null = null;
	let setupIds: Set<string> | null = null;
	let passwordChangeIds: Set<string> | null = null;
	let mfaEnrollmentIds: Set<string> | null = null;

	return createMiddleware({ type: "function" }).server(
		async ({ next, serverFnMeta }) => {
			clearPrincipalAttribution();
			exceptionIds ??= new Set(
				(await loadExceptions()).map((fn) => serverFnIdFromUrl(fn.url)),
			);
			setupIds ??= new Set(
				(await loadSetup()).map(({ fn }) => serverFnIdFromUrl(fn.url)),
			);
			passwordChangeIds ??= new Set(
				(await loadPasswordChangeEndpoints()).map((fn) =>
					serverFnIdFromUrl(fn.url),
				),
			);
			mfaEnrollmentIds ??= new Set(
				(await loadMfaEnrollment()).map((fn) => serverFnIdFromUrl(fn.url)),
			);

			const context: AuthContext = exceptionIds.has(serverFnMeta.id)
				? { principal: null }
				: await resolvePrincipal(
						setupIds,
						passwordChangeIds,
						mfaEnrollmentIds,
						serverFnMeta.id,
					);

			return next({ context });
		},
	);
}

/**
 * Resolve the one credential a request carries, or refuse it.
 *
 * The order is the whole of the setup restriction. An application session
 * wins outright — a holder of both is an ordinary user with a stale setup
 * cookie left over, and the session is what describes them. Only then is the
 * restricted credential considered, and a restricted caller is refused
 * anything outside the allowlist *here*, before the function's own
 * `authenticated()`, `adminRole()` or `permission()` policy gets a chance to
 * resolve them as an ordinary user.
 *
 * The refusal is a 403 carrying the purpose rather than a 401, because the
 * caller has a credential — it just does not reach this. That is what tells
 * the router which setup surface they belong on, and it says nothing about
 * tokens, sessions or what the holder may do.
 */
const resolvePrincipal = createServerOnlyFn(
	async (
		setupIds: Set<string>,
		passwordChangeIds: Set<string>,
		mfaEnrollmentIds: Set<string>,
		serverFnId: string,
	): Promise<AuthContext> => {
		const browser = await resolveBrowserOrNull();

		if (browser) {
			attributePrincipal(browser);
			if (
				isPasswordChangePrincipal(browser) &&
				!passwordChangeIds.has(serverFnId)
			) {
				throw new PasswordChangeRequiredError();
			}
			// Enrollment runs through Better Auth's own endpoints. The only server
			// functions it needs are the ones that confirm the user's identity.
			if (
				isMfaEnrollmentPrincipal(browser) &&
				!mfaEnrollmentIds.has(serverFnId)
			) {
				throw new MfaEnrollmentRequiredError();
			}
			return { principal: browser };
		}

		const restricted = await resolveRestrictedSetup(getRequest());

		if (!restricted) {
			throw new UnauthorizedError();
		}

		// The user id, and nothing else. A restricted principal has no role to
		// attribute and its secret half must not reach a log.
		const principal: SetupPrincipal = { kind: "setup", ...restricted };
		attributePrincipal(principal);

		if (!setupIds.has(serverFnId)) {
			throw new SetupRequiredError(restricted.purpose);
		}

		return { principal };
	},
);
