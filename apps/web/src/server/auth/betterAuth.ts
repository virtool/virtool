import { passkey } from "@better-auth/passkey";
import {
	AUTH_BASE_PATH,
	canAuthenticateWith,
	isValidUsername,
	normalizeUsername,
	RECENT_AUTHENTICATION_PASSKEY_OPTIONS_PATH,
	USERNAME_MAX_LENGTH,
	USERNAME_MIN_LENGTH,
} from "@virtool/contracts";
import { isPasskeyCredentialRegistered } from "@virtool/data/auth/passkeys";
import { hashPassword, verifyPassword } from "@virtool/data/auth/password";
import { createRateLimitStorage } from "@virtool/data/auth/rateLimits";
import { mfaEnrollmentRequired } from "@virtool/data/auth/session";
import type { Db } from "@virtool/data/db/pg";
import {
	authAccounts,
	authPasskeys,
	authRateLimits,
	authSessions,
	authTwoFactors,
	authVerifications,
} from "@virtool/data/db/schema/auth";
import { users } from "@virtool/data/db/schema/users";
import { type BetterAuthPlugin, betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import {
	APIError,
	createAuthEndpoint,
	sensitiveSessionMiddleware,
} from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { twoFactor, USERNAME_ERROR_CODES, username } from "better-auth/plugins";
import { tanstackStartCookies } from "better-auth/tanstack-start";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { isSecureOrigin } from "./cookies";
import { SESSION_FRESH_AGE_SECONDS } from "./freshness";
import { getNewPasskeyName, passkeyNamePlugin } from "./passkeyName";
import { assertDatabaseReachable } from "./probe";
import {
	RECENT_AUTHENTICATION_PATH,
	recentAuthenticationPlugin,
} from "./recentAuthenticationChallenge";
import {
	AUTH_IP_ADDRESS_OPTIONS,
	normalizeBrowserSessionMetadata,
} from "./sessionMetadata";
import { trustDeviceGuardPlugin } from "./trustDevice";

/**
 * The Better Auth endpoints the browser and Virtool's own server code call over
 * HTTP, as `METHOD path`. Every other endpoint, including any that a plugin or
 * an upgrade adds, answers 404.
 *
 * Password and second-factor sign-in, sign-out, sessions, passwords, and the
 * passkey list and its mutations, and TOTP removal and recovery-code
 * replacement go through `auth.api` in Virtool's server functions, which apply
 * Virtool's policy. `/two-factor/get-totp-uri` stays out because it returns the
 * confirmed TOTP secret again for only the password. `/two-factor/enable` stays
 * because enrollment needs it, and Better Auth refuses it once TOTP is
 * confirmed. Before confirmation it checks only the password, then replaces the
 * pending secret and returns the new one.
 *
 * The match is exact, so a variant of a path, such as one with a trailing
 * slash or in a different case, is refused.
 */
const HTTP_ALLOWED_ENDPOINTS = new Set(
	[
		["GET", "/passkey/generate-authenticate-options"],
		["POST", "/passkey/verify-authentication"],
		["GET", "/passkey/generate-register-options"],
		["POST", "/passkey/verify-registration"],
		["POST", "/two-factor/enable"],
		["POST", "/two-factor/verify-totp"],
		["GET", RECENT_AUTHENTICATION_PASSKEY_OPTIONS_PATH],
		["POST", RECENT_AUTHENTICATION_PATH],
	].map(([method, path]) => `${method} ${AUTH_BASE_PATH}${path}`),
);

/**
 * Limit passkey sign-in as Better Auth limits its own sign-in paths.
 *
 * Better Auth's default rule matches only paths that start with `/sign-in`,
 * `/sign-up`, `/change-password`, or `/change-email`. It does not match the
 * passkey paths.
 */
const PASSKEY_SIGN_IN_RATE_LIMIT = { window: 10, max: 3 };

/**
 * Limit passkey challenges separately from sign-in attempts.
 *
 * The sign-in form asks for a new challenge each time its autofill request
 * starts again, so the sign-in limit would refuse a user who cancels a passkey
 * dialog twice. An options request writes a challenge row, so the limit also
 * stops a caller who fills the verification table.
 */
const PASSKEY_OPTIONS_RATE_LIMIT = { window: 60, max: 10 };

/** Seven days, rolling, with no absolute cap. */
const SESSION_EXPIRES_IN_SECONDS = 7 * 24 * 60 * 60;

/** How often use of a session extends its expiry. */
const SESSION_UPDATE_AGE_SECONDS = 24 * 60 * 60;

/** What {@link createAuth} needs to build an instance. */
export type AuthOptions = {
	db: Db;
	publicOrigin: string;
	webauthnRpId: string;
	secret: string;
};

function virtoolSessionPlugin(db: Db) {
	return {
		id: "virtool-session",
		endpoints: {
			createRemediationSession: createAuthEndpoint.serverOnly(
				{
					method: "POST",
					body: z.object({ userId: z.number().int().positive() }),
				},
				async (ctx) => {
					const user = await ctx.context.internalAdapter.findUserById(
						String(ctx.body.userId),
					);
					if (!user) {
						throw new APIError("UNAUTHORIZED");
					}

					const session = await ctx.context.internalAdapter.createSession(
						user.id,
					);
					await setSessionCookie(ctx, { session, user });

					return ctx.json({ user });
				},
			),
			createStepUpSession: createAuthEndpoint.serverOnly(
				{
					method: "POST",
					use: [sensitiveSessionMiddleware],
				},
				async (ctx) => {
					const current = ctx.context.session;
					const sessionId = Number(current.session.id);
					const userId = Number(current.user.id);
					if (
						!Number.isSafeInteger(sessionId) ||
						!Number.isSafeInteger(userId)
					) {
						throw new APIError("UNAUTHORIZED");
					}
					const replacement = await ctx.context.internalAdapter.createSession(
						current.user.id,
						false,
						{ replacementForSessionId: sessionId },
						true,
					);
					const deleted = await db
						.delete(authSessions)
						.where(
							and(
								eq(authSessions.id, sessionId),
								eq(authSessions.userId, userId),
								eq(authSessions.token, current.session.token),
							),
						)
						.returning({ id: authSessions.id });

					if (deleted.length !== 1) {
						await ctx.context.internalAdapter.deleteSession(replacement.token);
						throw new APIError("UNAUTHORIZED", {
							code: "STEP_UP_SESSION_ENDED",
							message: "Session ended during authentication",
						});
					}

					try {
						await setSessionCookie(ctx, {
							session: replacement,
							user: current.user,
						});
					} catch (err) {
						await ctx.context.internalAdapter.deleteSession(replacement.token);
						throw err;
					}

					return ctx.json({
						createdAt: replacement.createdAt,
						sessionId: replacement.id,
					});
				},
			),
		},
	} satisfies BetterAuthPlugin;
}

function rejectUnverifiedUser(): never {
	throw new APIError("BAD_REQUEST", {
		code: "USER_VERIFICATION_REQUIRED",
		message: "The authenticator did not verify the user",
	});
}

function rejectRegisteredPasskey(): never {
	throw new APIError("BAD_REQUEST", {
		code: "PASSKEY_ALREADY_REGISTERED",
		message: "Passkey already registered",
	});
}

/**
 * Build the Better Auth instance.
 *
 * Better Auth handles authentication only. Virtool keeps account state,
 * authorization, API keys and first-user detection; `./policy` remains the
 * only authority for what a caller may do.
 *
 * `@simplewebauthn/server` is a direct dependency so the passkey plugin's inferred
 * types are nameable across the server/browser TypeScript project boundary. Its
 * range must stay inside the plugin's, so there is one copy.
 *
 * Takes its dependencies as arguments so tests can build an instance against a
 * throwaway database.
 */
export function createAuth({
	db,
	publicOrigin,
	webauthnRpId,
	secret,
}: AuthOptions) {
	const auth = betterAuth({
		appName: "Virtool",
		baseURL: publicOrigin,
		basePath: AUTH_BASE_PATH,
		secret,
		rateLimit: {
			enabled: true,
			customStorage: createRateLimitStorage(db),
			// Keys are paths without the base path.
			customRules: {
				"/passkey/generate-authenticate-options": PASSKEY_OPTIONS_RATE_LIMIT,
				"/passkey/verify-authentication": PASSKEY_SIGN_IN_RATE_LIMIT,
			},
		},
		// The one origin this instance answers on. Better Auth always trusts the
		// origin of a static `baseURL`, so this entry adds no origin. It states
		// the complete list where a reader can see it.
		trustedOrigins: [publicOrigin],
		database: drizzleAdapter(db, {
			provider: "pg",
			// Named explicitly rather than left to `db._.fullSchema`. Better Auth
			// addresses models by singular name (`user`, `session`) while the schema
			// exports them plural, so explicit mapping keeps model ownership clear.
			schema: {
				user: users,
				account: authAccounts,
				session: authSessions,
				verification: authVerifications,
				twoFactor: authTwoFactors,
				passkey: authPasskeys,
				rateLimit: authRateLimits,
			},
		}),
		session: {
			expiresIn: SESSION_EXPIRES_IN_SECONDS,
			updateAge: SESSION_UPDATE_AGE_SECONDS,
			cookieCache: { enabled: false },
			freshAge: SESSION_FRESH_AGE_SECONDS,
			additionalFields: {
				replacementForSessionId: {
					type: "number",
					input: false,
					returned: false,
				},
			},
		},
		advanced: {
			ipAddress: AUTH_IP_ADDRESS_OPTIONS,
			useSecureCookies: isSecureOrigin(publicOrigin),
			// Stated rather than left to default. Better Auth turns its origin check
			// off whenever `NODE_ENV` is `test`, so without this the suite would
			// exercise a configuration production never runs and prove nothing about
			// the one it does.
			disableOriginCheck: false,
			database: {
				// The reason `users.id` survives as the integer every domain foreign
				// key and wire contract already references. `"serial"` makes Better
				// Auth omit `id` on insert, leaving it to the identity column.
				// Better Auth still returns `id` and every foreign key as a string,
				// so code that uses one with a Virtool table converts it with
				// `Number(...)`.
				//
				// The setting is instance-wide — there is no per-model
				// switch — so the auxiliary tables are keyed the same way. That is
				// why `packages/data/src/db/schema/auth.ts` gives each of them an
				// identity primary key instead of a uuid.
				generateId: "serial",
				// The check requires every column Better Auth does not write to be
				// nullable or defaulted, so that its inserts succeed. Better Auth
				// never inserts into `users` here (sign-up is off), and `settings`
				// is a NOT NULL Virtool column.
				validateSchema: false,
			},
		},
		emailAndPassword: {
			enabled: true,
			// Virtool has no public sign-up: an administrator creates a pending
			// account, or the first-run bootstrap creates the first one. Both stay
			// Virtool workflows.
			disableSignUp: true,
			// Legacy bcrypt hashes have to keep verifying until a sign-in replaces
			// them, so Better Auth uses Virtool's hashing rather than its default
			// scrypt. `@virtool/data/auth/password` is the one place the algorithms
			// and their parameters are stated.
			password: {
				hash: async (password) =>
					(await hashPassword(password)).toString("utf8"),
				verify: async ({ hash, password }) =>
					verifyPassword(password, Buffer.from(hash, "utf8")),
			},
		},
		databaseHooks: {
			session: {
				create: {
					// Better Auth answers *who*, so the Virtool states that gate a
					// sign-in are enforced at the one point every password, passkey and
					// two-factor path has to pass through.
					//
					// A deactivated user gets the same 401 the wrong password gets: that
					// an account exists but is switched off is not something an
					// unauthenticated caller should be able to read off the response. An
					// account that has not completed setup gets it too, and for the same
					// reason — an outstanding invitation is not public information. A
					// principal kind that can't sign in gets it too.
					//
					// This is also what keeps a setup flow from short-circuiting itself.
					// A completion transaction moves the account out of `pending` before
					// its caller mints any session, so an ordinary session can only ever
					// be issued to an account that is already eligible for one.
					before: async (session) => {
						const [user] = await db
							.select({
								active: users.active,
								kind: users.kind,
								lifecycleState: users.lifecycleState,
							})
							.from(users)
							.where(eq(users.id, Number(session.userId)))
							.limit(1);

						if (
							!user?.active ||
							user.lifecycleState !== "normal" ||
							!canAuthenticateWith(user.kind, "sign_in")
						) {
							throw APIError.from(
								"UNAUTHORIZED",
								USERNAME_ERROR_CODES.INVALID_USERNAME_OR_PASSWORD,
							);
						}

						return {
							data: {
								...session,
								...normalizeBrowserSessionMetadata(undefined, session),
							},
						};
					},
				},
			},
		},
		plugins: [
			virtoolSessionPlugin(db),
			trustDeviceGuardPlugin(),
			recentAuthenticationPlugin({
				db,
				origin: publicOrigin,
				rpID: webauthnRpId,
				async verify(headers, challenge): Promise<void> {
					if (challenge.method === "password") {
						await auth.api.verifyPassword({
							headers,
							body: { password: challenge.password },
						});
					} else {
						await auth.api.verifyTOTP({
							headers,
							body: { code: challenge.code, trustDevice: false },
						});
					}
				},
			}),
			// A username is stored only in its normalized form, so the plugin keeps
			// no separate display copy. It normalizes before it validates, so a
			// user who types a username in any case signs in with it.
			//
			// The plugin checks the rule before the user lookup, so a username it
			// rejects is one that could exist but never sign in.
			username({
				displayUsername: false,
				usernameNormalization: normalizeUsername,
				validationOrder: { username: "post-normalization" },
				usernameValidator: isValidUsername,
				minUsernameLength: USERNAME_MIN_LENGTH,
				maxUsernameLength: USERNAME_MAX_LENGTH,
			}),
			twoFactor({
				issuer: "Virtool",
				// Recovery codes are not optional in this plugin — enrolling in TOTP
				// always mints a set — so the only choice here is how they are held.
				// Encrypted, because a code is a second factor in plaintext and the
				// row sits beside the TOTP secret it would otherwise stand in for.
				backupCodeOptions: { storeBackupCodes: "encrypted" },
			}),
			passkeyNamePlugin(db),
			passkey({
				rpID: webauthnRpId,
				rpName: "Virtool",
				origin: publicOrigin,
				authenticatorSelection: {
					// Discoverable, so a user can sign in without typing a username first.
					residentKey: "required",
					// The authenticator must prove a person was present *and* verified —
					// a PIN, a fingerprint, a face. Without it a passkey degrades to
					// possession of an unlocked device.
					userVerification: "required",
				},
				// The plugin already requires user verification because of the
				// setting above. These checks keep that guarantee if the plugin's
				// defaults change.
				registration: {
					async afterVerification({ ctx, verification }) {
						const info = verification.registrationInfo;
						if (!info?.userVerified) {
							rejectUnverifiedUser();
						}
						if (await isPasskeyCredentialRegistered(db, info.credential.id)) {
							rejectRegisteredPasskey();
						}
						return {
							name: getNewPasskeyName(
								info.aaguid,
								ctx.headers?.get("user-agent") ?? null,
							),
						};
					},
				},
				authentication: {
					afterVerification({ verification }) {
						if (!verification.authenticationInfo.userVerified) {
							rejectUnverifiedUser();
						}
					},
				},
			}),
			// Must stay last: it copies whatever `set-cookie` the endpoints above
			// produced onto the TanStack Start response, so a plugin registered
			// after it would set cookies this never sees.
			tanstackStartCookies(),
		],
	});
	return auth;
}

// Enrollment is Better Auth's own `enable` then `verify-totp`, or a passkey
// registration. Confirmed TOTP or a stored passkey lifts the restriction on the
// next request. Registration needs a fresh session, so the challenge that
// renews a stale one is reachable too.
const MFA_ENROLLMENT_ALLOWED_PATHS = new Set([
	`${AUTH_BASE_PATH}/two-factor/enable`,
	`${AUTH_BASE_PATH}/two-factor/verify-totp`,
	`${AUTH_BASE_PATH}/passkey/generate-register-options`,
	`${AUTH_BASE_PATH}/passkey/verify-registration`,
	`${AUTH_BASE_PATH}${RECENT_AUTHENTICATION_PATH}`,
]);

/**
 * Wrap Better Auth's raw handler with Virtool's endpoint allow-list and its
 * password-change and required-MFA restrictions.
 *
 * Better Auth answers a failed query with a bare 500, so a server error is
 * checked against the database to let an outage reach the client as a 503.
 */
export function createAuthRequestHandler(
	db: Db,
	auth: ReturnType<typeof createAuth>,
): (request: Request) => Promise<Response> {
	return async function handleAuthRequest(request: Request): Promise<Response> {
		let response: Response;
		try {
			response = await routeAuthRequest(request);
		} catch (err) {
			await assertDatabaseReachable(db);
			throw err;
		}
		if (response.status >= 500) {
			await assertDatabaseReachable(db);
		}
		return response;
	};

	async function routeAuthRequest(request: Request): Promise<Response> {
		const pathname = new URL(request.url).pathname;
		if (!HTTP_ALLOWED_ENDPOINTS.has(`${request.method} ${pathname}`)) {
			return new Response(null, { status: 404 });
		}

		const session = await auth.api.getSession({
			headers: request.headers,
			query: { disableCookieCache: true, disableRefresh: true },
		});

		if (session) {
			const userId = Number(session.user.id);
			const [user] = Number.isSafeInteger(userId)
				? await db
						.select({
							mfaEnrollmentRequired,
							passwordChangeRequired: users.passwordChangeRequired,
						})
						.from(users)
						.where(eq(users.id, userId))
						.limit(1)
				: [];

			if (!user) {
				return Response.json(
					{ code: "UNAUTHORIZED", message: "Unauthorized" },
					{ status: 401 },
				);
			}

			if (user.passwordChangeRequired) {
				return Response.json(
					{
						code: "PASSWORD_CHANGE_REQUIRED",
						message: "Password change required",
					},
					{ status: 403 },
				);
			}

			if (
				user.mfaEnrollmentRequired &&
				!MFA_ENROLLMENT_ALLOWED_PATHS.has(pathname)
			) {
				return Response.json(
					{
						code: "MFA_ENROLLMENT_REQUIRED",
						message: "MFA enrollment required",
					},
					{ status: 403 },
				);
			}
		}

		return auth.handler(request);
	}
}
