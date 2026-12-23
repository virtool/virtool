import {
	type AccountLifecycleState,
	AUTH_BASE_PATH,
	type UserKind,
} from "@virtool/contracts";
import type { Db } from "@virtool/data/db/pg";
import {
	authAccounts,
	authPasskeys,
	authRateLimits,
	authSessions,
	authTwoFactors,
} from "@virtool/data/db/schema/auth";
import { settings } from "@virtool/data/db/schema/settings";
import { users } from "@virtool/data/db/schema/users";
import {
	createTestDatabase,
	type TestDatabase,
} from "@virtool/data/db/test/fixtures";
import { seedSettings } from "@virtool/data/settings/test/fixtures";
import { symmetricDecrypt } from "better-auth/crypto";
import { eq, like } from "drizzle-orm";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import {
	BrowserSessionEndedError,
	revokeOtherActiveBrowserSessions,
} from "../account/service";
import { silenceLogs } from "../test/silenceLogs";
import { createAuth, createAuthRequestHandler } from "./betterAuth";
import { SESSION_FRESH_AGE_SECONDS } from "./freshness";

const ORIGIN = "https://virtool.test";

const AUTH_SECRET = "test-auth-secret-test-auth-secret";

/**
 * A `$2b$12$` hash copied out of a production-shaped `users.password`, of the
 * password below. Written as a literal rather than produced by `hashPassword`
 * so this proves Better Auth verifies *stored* bytes, not bytes it just made.
 */
const LEGACY_HASH =
	"$2b$12$YZZHj6hv6jXthfSY0zt8oO0Sk47cjiLCTP.sQHRBYQJVJZ0ALjsxu";

const LEGACY_PASSWORD = "correct-horse-battery-staple";

let database: TestDatabase;
let db: Db;
let auth: ReturnType<typeof createAuth>;

beforeAll(async () => {
	database = await createTestDatabase();
	db = database.db;
	auth = createAuth({
		db,
		publicOrigin: ORIGIN,
		webauthnRpId: "virtool.test",
		secret: AUTH_SECRET,
	});
}, 60_000);

afterAll(async () => {
	await database.drop();
});

beforeEach(async () => {
	await Promise.all([
		db.delete(users),
		db.delete(authRateLimits),
		db.delete(settings),
	]);
});

function post(path: string, body: unknown, origin = ORIGIN): Request {
	return new Request(`${ORIGIN}${AUTH_BASE_PATH}${path}`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			origin,
			// Better Auth validates the origin only on a request that carries
			// cookies; a request without them is a first login, checked instead
			// through Sec-Fetch metadata. A cross-site POST from a browser that
			// already holds a session is the case worth pinning, and it always
			// carries this.
			cookie: "vt-test=1",
		},
		body: JSON.stringify(body),
	});
}

/**
 * Seed a user the way the legacy migration will: the Virtool row, plus one
 * `credential` account carrying the bcrypt hash verbatim.
 */
async function seedMigratedUser(
	hash = LEGACY_HASH,
	state: {
		active?: boolean;
		kind?: UserKind;
		lifecycleState?: AccountLifecycleState;
	} = {},
): Promise<number> {
	// A pending row carries no legacy password or username — the
	// `pending_has_no_password` and `username_matches_lifecycle_state`
	// constraints refuse them — so the credential exists only on the Better
	// Auth side, which is the state a half-finished completion would leave
	// behind.
	//
	// A non-human row carries no password or password change date, which the
	// constraints by kind refuse. Its credential exists only on the Better
	// Auth side, so only the kind check stands between it and a session.
	const pending = state.lifecycleState === "pending";
	const human = (state.kind ?? "human") === "human";
	const [user] = await db
		.insert(users)
		.values({
			username: pending ? null : "alice",
			name: "Alice",
			email: "alice@virtool.test",
			kind: state.kind ?? "human",
			password: pending || !human ? null : Buffer.from(hash, "utf8"),
			lastPasswordChange: human ? new Date() : null,
			settings: {},
			active: state.active ?? true,
			lifecycleState: state.lifecycleState ?? "normal",
		})
		.returning({ id: users.id });

	const userId = (user as { id: number }).id;

	await db.insert(authAccounts).values({
		accountId: String(userId),
		providerId: "credential",
		userId,
		password: hash,
		createdAt: new Date(),
		updatedAt: new Date(),
	});

	return userId;
}

describe("configuration", () => {
	function build(publicOrigin = ORIGIN) {
		return createAuth({
			db,
			publicOrigin,
			webauthnRpId: "virtool.test",
			secret: AUTH_SECRET,
		});
	}

	it("configures the explicit recent-authentication window", () => {
		expect(auth.options.session?.freshAge).toBe(SESSION_FRESH_AGE_SECONDS);
	});

	it("states the session lifetime", () => {
		expect(auth.options.session?.expiresIn).toBe(7 * 24 * 60 * 60);
		expect(auth.options.session?.updateAge).toBe(24 * 60 * 60);
	});

	it("leaves cookies insecure for an http origin", async () => {
		await seedMigratedUser();

		const response = await build("http://localhost:5173").handler(
			new Request(`http://localhost:5173${AUTH_BASE_PATH}/sign-in/username`, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					origin: "http://localhost:5173",
				},
				body: JSON.stringify({
					username: "alice",
					password: LEGACY_PASSWORD,
				}),
			}),
		);

		const cookie = response.headers.get("set-cookie");

		expect(cookie).toContain("HttpOnly");
		expect(cookie).not.toContain("Secure");
	});
});

describe("legacy bcrypt credentials", () => {
	it("authenticates a copied production hash without rehashing it", async () => {
		const userId = await seedMigratedUser();

		const response = await auth.handler(
			post("/sign-in/username", {
				username: "alice",
				password: LEGACY_PASSWORD,
			}),
		);

		expect(response.status).toBe(200);

		// The session is Better Auth's own table, keyed to the integer users.id.
		const [session] = await db
			.select({
				userId: authSessions.userId,
				createdAt: authSessions.createdAt,
				expiresAt: authSessions.expiresAt,
			})
			.from(authSessions);

		expect(session?.userId).toBe(userId);
		expect(
			(session?.expiresAt.getTime() ?? 0) - (session?.createdAt.getTime() ?? 0),
		).toBeCloseTo(7 * 24 * 60 * 60_000, -2);

		// Verification must not rewrite the stored hash.
		const [account] = await db
			.select({ password: authAccounts.password })
			.from(authAccounts)
			.where(eq(authAccounts.userId, userId));

		expect(account?.password).toBe(LEGACY_HASH);
	});

	it("captures bounded session recognition metadata", async () => {
		await seedMigratedUser();
		const request = post("/sign-in/username", {
			username: "alice",
			password: LEGACY_PASSWORD,
		});
		request.headers.set("x-forwarded-for", "2001:db8::1");
		request.headers.set(
			"user-agent",
			`Mozilla/5.0 (Windows NT 10.0) Chrome/140.0.0.0 ${"x".repeat(600)}`,
		);

		expect((await auth.handler(request)).status).toBe(200);
		const [session] = await db.select().from(authSessions);

		expect(session).toMatchObject({
			ipAddress: "2001:0db8:0000:0000:0000:0000:0000:0000",
		});
		expect(session?.userAgent).toHaveLength(512);
	});

	it("signs in a user stored as alice with ALICE", async () => {
		await seedMigratedUser();

		const response = await auth.handler(
			post("/sign-in/username", {
				username: "ALICE",
				password: LEGACY_PASSWORD,
			}),
		);

		expect(response.status).toBe(200);
	});

	it("refuses the wrong password", async () => {
		silenceLogs();
		await seedMigratedUser();

		const response = await auth.handler(
			post("/sign-in/username", { username: "alice", password: "wrong" }),
		);

		expect(response.status).toBe(401);
		expect(await db.select().from(authSessions)).toHaveLength(0);
	});

	it("refuses a corrupt hash without saying the account exists", async () => {
		silenceLogs();
		await seedMigratedUser("not-a-bcrypt-hash");

		const corrupt = await auth.handler(
			post("/sign-in/username", {
				username: "alice",
				password: LEGACY_PASSWORD,
			}),
		);

		const missing = await auth.handler(
			post("/sign-in/username", {
				username: "nobody",
				password: LEGACY_PASSWORD,
			}),
		);

		expect(corrupt.status).toBe(401);
		expect(corrupt.status).toBe(missing.status);
		expect(await corrupt.text()).toBe(await missing.text());
		expect(await db.select().from(authSessions)).toHaveLength(0);
	});
});

describe("principal kinds", () => {
	it.each(["service", "system", "unknown"] as const)(
		"refuses a password sign-in for a %s principal",
		async (kind) => {
			silenceLogs();
			await seedMigratedUser(LEGACY_HASH, { kind });

			const response = await auth.handler(
				post("/sign-in/username", {
					username: "alice",
					password: LEGACY_PASSWORD,
				}),
			);

			expect(response.status).toBe(401);
			expect(await db.select().from(authSessions)).toHaveLength(0);
		},
	);

	it.each(["service", "system", "unknown"] as const)(
		"refuses a server-minted session for a %s principal",
		async (kind) => {
			silenceLogs();
			const userId = await seedMigratedUser(LEGACY_HASH, { kind });

			await expect(
				auth.api.createRemediationSession({ body: { userId } }),
			).rejects.toThrow();
			expect(await db.select().from(authSessions)).toHaveLength(0);
		},
	);

	it("mints a server-minted session for a human", async () => {
		const userId = await seedMigratedUser();

		await auth.api.createRemediationSession({ body: { userId } });

		expect(await db.select().from(authSessions)).toHaveLength(1);
	});
});

describe("the mounted handler", () => {
	it.each([
		["POST", "/sign-in/username"],
		["POST", "/sign-in/email"],
		["POST", "/sign-up/email"],
		["POST", "/is-username-available"],
		["POST", "/update-user"],
		["POST", "/change-password"],
		["POST", "/verify-password"],
		["GET", "/get-session"],
		["POST", "/sign-out"],
		["GET", "/list-sessions"],
		["POST", "/revoke-session"],
		["POST", "/revoke-sessions"],
		["POST", "/revoke-other-sessions"],
		["POST", "/two-factor/get-totp-uri"],
		["POST", "/two-factor/generate-backup-codes"],
		["POST", "/two-factor/disable"],
		["POST", "/two-factor/verify-backup-code"],
		["GET", "/passkey/list-user-passkeys"],
		["GET", "/passkey/list-user-passkeys/"],
		["POST", "/Two-Factor/Enable"],
		["GET", "/two-factor/enable"],
		["GET", "/not-a-real-endpoint"],
	])("does not serve %s %s", async (method, path) => {
		await seedMigratedUser();
		const signIn = await auth.handler(
			post("/sign-in/username", {
				username: "alice",
				password: LEGACY_PASSWORD,
			}),
		);
		const cookie = signIn.headers.get("set-cookie")?.split(";", 1)[0] ?? "";
		const handler = createAuthRequestHandler(db, auth);
		const sessions = await db.select().from(authSessions);

		const response = await handler(
			new Request(`${ORIGIN}${AUTH_BASE_PATH}${path}`, {
				method,
				headers: {
					"content-type": "application/json",
					cookie,
					origin: ORIGIN,
				},
				...(method === "POST" && {
					body: JSON.stringify({
						username: "alice",
						email: "alice@virtool.test",
						password: LEGACY_PASSWORD,
						name: "Mallory",
					}),
				}),
			}),
		);

		expect(response.status).toBe(404);
		expect(await db.select().from(authSessions)).toEqual(sessions);
	});

	it.each([
		["GET", "/passkey/generate-authenticate-options"],
		["POST", "/passkey/verify-authentication"],
		["GET", "/passkey/generate-register-options"],
		["POST", "/passkey/verify-registration"],
		["POST", "/two-factor/enable"],
		["POST", "/two-factor/verify-totp"],
		["GET", "/virtool-session/passkey-options"],
		["POST", "/virtool-session/challenge"],
	])("serves %s %s", async (method, path) => {
		await seedMigratedUser();
		const signIn = await auth.handler(
			post("/sign-in/username", {
				username: "alice",
				password: LEGACY_PASSWORD,
			}),
		);
		const cookie = signIn.headers.get("set-cookie")?.split(";", 1)[0] ?? "";
		const handler = createAuthRequestHandler(db, auth);

		const response = await handler(
			new Request(`${ORIGIN}${AUTH_BASE_PATH}${path}`, {
				method,
				headers: {
					"content-type": "application/json",
					cookie,
					origin: ORIGIN,
				},
				...(method === "POST" && { body: JSON.stringify({}) }),
			}),
		);

		expect(response.status).not.toBe(404);
	});

	it("serves Better Auth account operations for a signed-in session", async () => {
		await seedMigratedUser();
		const signInResponse = await auth.handler(
			post("/sign-in/username", {
				username: "alice",
				password: LEGACY_PASSWORD,
			}),
		);
		const cookie = signInResponse.headers.get("set-cookie")?.split(";", 1)[0];
		expect(cookie).toBeDefined();

		const handler = createAuthRequestHandler(db, auth);
		const response = await handler(
			new Request(`${ORIGIN}${AUTH_BASE_PATH}/two-factor/enable`, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					cookie: cookie as string,
					origin: ORIGIN,
				},
				body: JSON.stringify({ password: LEGACY_PASSWORD }),
			}),
		);

		expect(response.status).toBe(200);
	});

	it("refuses to replace an enrolled TOTP factor", async () => {
		await seedMigratedUser();
		const signIn = await auth.handler(
			post("/sign-in/username", {
				username: "alice",
				password: LEGACY_PASSWORD,
			}),
		);
		const cookie = signIn.headers.get("set-cookie")?.split(";", 1)[0] ?? "";
		const handler = createAuthRequestHandler(db, auth);

		function enable() {
			return handler(
				new Request(`${ORIGIN}${AUTH_BASE_PATH}/two-factor/enable`, {
					method: "POST",
					headers: {
						"content-type": "application/json",
						cookie,
						origin: ORIGIN,
					},
					body: JSON.stringify({ password: LEGACY_PASSWORD }),
				}),
			);
		}

		expect((await enable()).status).toBe(200);
		await db.update(authTwoFactors).set({ verified: true });
		await db.update(users).set({ twoFactorEnabled: true });
		const factors = await db.select().from(authTwoFactors);

		const response = await enable();

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			code: "TOTP_ALREADY_ENABLED",
		});
		expect(await db.select().from(authTwoFactors)).toEqual(factors);
	});

	it("blocks every endpoint until a required password change", async () => {
		await seedMigratedUser();
		const signIn = await auth.handler(
			post("/sign-in/username", {
				username: "alice",
				password: LEGACY_PASSWORD,
			}),
		);
		const cookie = signIn.headers.get("set-cookie")?.split(";", 1)[0] ?? "";
		await db.update(users).set({ passwordChangeRequired: true });

		const response = await createAuthRequestHandler(
			db,
			auth,
		)(
			new Request(`${ORIGIN}${AUTH_BASE_PATH}/two-factor/enable`, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					cookie,
					origin: ORIGIN,
				},
				body: JSON.stringify({ password: LEGACY_PASSWORD }),
			}),
		);

		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({
			code: "PASSWORD_CHANGE_REQUIRED",
		});
	});

	describe("under the required MFA policy", () => {
		async function signInUnenrolled(): Promise<string> {
			await seedSettings(db, { mfaPolicy: "required" });
			await seedMigratedUser();
			const response = await auth.handler(
				post("/sign-in/username", {
					username: "alice",
					password: LEGACY_PASSWORD,
				}),
			);
			const cookie = response.headers.get("set-cookie")?.split(";", 1)[0];
			if (!cookie) {
				throw new Error("sign-in set no cookie");
			}
			return cookie;
		}

		function authRequest(path: string, cookie: string, body: unknown) {
			return new Request(`${ORIGIN}${AUTH_BASE_PATH}${path}`, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					cookie,
					origin: ORIGIN,
				},
				body: JSON.stringify(body),
			});
		}

		it("blocks account operations for an unenrolled session", async () => {
			const cookie = await signInUnenrolled();
			const handler = createAuthRequestHandler(db, auth);

			const response = await handler(
				new Request(
					`${ORIGIN}${AUTH_BASE_PATH}/passkey/generate-authenticate-options`,
					{ headers: { cookie } },
				),
			);

			expect(response.status).toBe(403);
			expect(await response.json()).toEqual({
				code: "MFA_ENROLLMENT_REQUIRED",
				message: "MFA enrollment required",
			});
		});

		it("lets an unenrolled session start TOTP enrollment", async () => {
			const cookie = await signInUnenrolled();
			const handler = createAuthRequestHandler(db, auth);

			const response = await handler(
				authRequest("/two-factor/enable", cookie, {
					password: LEGACY_PASSWORD,
				}),
			);

			expect(response.status).toBe(200);
			expect(await response.json()).toMatchObject({
				totpURI: expect.stringMatching(/^otpauth:\/\/totp\//),
			});
		});

		it("lifts the restriction once the user is enrolled", async () => {
			const cookie = await signInUnenrolled();
			const handler = createAuthRequestHandler(db, auth);
			await handler(
				authRequest("/two-factor/enable", cookie, {
					password: LEGACY_PASSWORD,
				}),
			);
			await db.update(users).set({ twoFactorEnabled: true });

			const response = await handler(
				new Request(
					`${ORIGIN}${AUTH_BASE_PATH}/passkey/generate-authenticate-options`,
					{ headers: { cookie } },
				),
			);

			expect(response.status).not.toBe(403);
		});

		it("lifts the restriction for a user with a passkey", async () => {
			const cookie = await signInUnenrolled();
			const handler = createAuthRequestHandler(db, auth);
			const [user] = await db.select({ id: users.id }).from(users);
			if (!user) {
				throw new Error("no seeded user");
			}
			await db.insert(authPasskeys).values({
				userId: user.id,
				publicKey: "public-key",
				credentialID: "credential-1",
				counter: 0,
				deviceType: "singleDevice",
				backedUp: false,
			});

			const response = await handler(
				new Request(
					`${ORIGIN}${AUTH_BASE_PATH}/passkey/generate-authenticate-options`,
					{ headers: { cookie } },
				),
			);

			expect(response.status).not.toBe(403);
		});
	});

	it("refuses a cross-origin request from a cookie-bearing browser", async () => {
		silenceLogs();
		await seedMigratedUser();

		const response = await auth.handler(
			post(
				"/sign-in/username",
				{ username: "alice", password: LEGACY_PASSWORD },
				"https://phishing.example",
			),
		);

		expect(response.status).toBe(403);
		expect(await db.select().from(authSessions)).toHaveLength(0);
	});

	it("answers UNAUTHORIZED when the session's user row is missing", async () => {
		await seedMigratedUser();
		const signIn = await auth.handler(
			post("/sign-in/username", {
				username: "alice",
				password: LEGACY_PASSWORD,
			}),
		);
		const cookie = signIn.headers.get("set-cookie")?.split(";", 1)[0] ?? "";
		await db.delete(users);

		const response = await createAuthRequestHandler(
			db,
			auth,
		)(
			new Request(`${ORIGIN}${AUTH_BASE_PATH}/two-factor/enable`, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					cookie,
					origin: ORIGIN,
				},
				body: JSON.stringify({ password: LEGACY_PASSWORD }),
			}),
		);

		expect(response.status).toBe(401);
		expect(await response.json()).toMatchObject({ code: "UNAUTHORIZED" });
	});

	it("refuses a request to trust the device", async () => {
		const handler = createAuthRequestHandler(db, auth);

		const response = await handler(
			post("/two-factor/verify-totp", { code: "000000", trustDevice: true }),
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			code: "TRUST_DEVICE_UNSUPPORTED",
		});
	});

	it("answers 404 on an unknown path rather than falling through", async () => {
		const response = await auth.handler(
			new Request(`${ORIGIN}${AUTH_BASE_PATH}/not-a-real-endpoint`, {
				method: "GET",
			}),
		);

		expect(response.status).toBe(404);
	});

	it("refuses an unsupported method", async () => {
		const response = await auth.handler(
			new Request(`${ORIGIN}${AUTH_BASE_PATH}/sign-in/username`, {
				method: "GET",
			}),
		);

		expect(response.status).toBe(404);
	});

	it("sets the session cookie http-only, secure and same-site lax", async () => {
		await seedMigratedUser();

		const response = await auth.handler(
			post("/sign-in/username", {
				username: "alice",
				password: LEGACY_PASSWORD,
			}),
		);

		const cookie = response.headers.get("set-cookie");

		expect(cookie).toContain("HttpOnly");
		expect(cookie).toContain("Secure");
		expect(cookie).toContain("SameSite=Lax");
	});
});

describe("step-up session replacement", () => {
	async function signInForReplacement() {
		await seedMigratedUser();
		const response = await auth.handler(
			post("/sign-in/username", {
				username: "alice",
				password: LEGACY_PASSWORD,
			}),
		);
		const cookie = response.headers.get("set-cookie")?.split(";", 1)[0];
		if (!cookie) {
			throw new Error("sign-in did not set a session cookie");
		}
		const [session] = await db.select().from(authSessions);
		if (!session) {
			throw new Error("sign-in did not create a session");
		}
		return { cookie, session };
	}

	async function startTotpEnrollment(cookie: string): Promise<void> {
		const request = post("/two-factor/enable", { password: LEGACY_PASSWORD });
		request.headers.set("cookie", cookie);
		expect((await auth.handler(request)).status).toBe(200);
	}

	async function getCurrentTotpCode(): Promise<string> {
		const [factor] = await db.select().from(authTwoFactors);
		if (!factor) {
			throw new Error("enrollment did not create a factor");
		}
		const { code } = await auth.api.generateTOTP({
			body: {
				secret: await symmetricDecrypt({
					key: AUTH_SECRET,
					data: factor.secret,
				}),
			},
		});
		return code;
	}

	it("refuses a correct code for an unconfirmed TOTP enrollment", async () => {
		const { cookie, session } = await signInForReplacement();
		await startTotpEnrollment(cookie);
		const totp = vi.spyOn(auth.api, "verifyTOTP");
		try {
			const request = post("/virtool-session/challenge", {
				method: "totp",
				code: await getCurrentTotpCode(),
			});
			request.headers.set("cookie", cookie);
			const response = await auth.handler(request);

			expect(response.status).toBe(400);
			expect(await response.json()).toMatchObject({ code: "TOTP_NOT_ENABLED" });
			expect(totp).not.toHaveBeenCalled();
		} finally {
			totp.mockRestore();
		}

		const [factor] = await db.select().from(authTwoFactors);
		const [user] = await db.select().from(users);
		expect(factor?.verified).toBe(false);
		expect(user?.twoFactorEnabled).not.toBe(true);
		expect(await db.select().from(authSessions)).toEqual([session]);
	});

	it("accepts a correct code for a confirmed TOTP enrollment", async () => {
		const { cookie, session } = await signInForReplacement();
		await startTotpEnrollment(cookie);
		await db.update(authTwoFactors).set({ verified: true });

		const request = post("/virtool-session/challenge", {
			method: "totp",
			code: await getCurrentTotpCode(),
		});
		request.headers.set("cookie", cookie);

		expect((await auth.handler(request)).status).toBe(200);
		expect(await db.select().from(authSessions)).toEqual([session]);
	});

	it("shares the challenge limit across methods and releases it after expiry", async () => {
		const { cookie } = await signInForReplacement();
		await startTotpEnrollment(cookie);
		await db.update(authTwoFactors).set({ verified: true });
		const password = vi.spyOn(auth.api, "verifyPassword");
		const totp = vi.spyOn(auth.api, "verifyTOTP");
		try {
			for (const method of [
				"password",
				"totp",
				"password",
				"totp",
				"password",
			]) {
				const request = post(
					"/virtool-session/challenge",
					method === "password"
						? { method, password: "wrong-password" }
						: { method, code: "000000" },
				);
				request.headers.set("cookie", cookie);
				const response = await auth.handler(request);
				expect(response.status).toBeGreaterThanOrEqual(400);
				expect(response.status).toBeLessThan(429);
			}
			for (const method of ["password", "totp"]) {
				const request = post(
					"/virtool-session/challenge",
					method === "password"
						? { method, password: LEGACY_PASSWORD }
						: { method, code: "000000" },
				);
				request.headers.set("cookie", cookie);
				const response = await auth.handler(request);
				expect(response.status).toBe(429);
				expect(Number(response.headers.get("x-retry-after"))).toBeGreaterThan(
					0,
				);
			}
			expect(password).not.toHaveBeenCalled();
			expect(totp).toHaveBeenCalledTimes(2);
			expect(totp).toHaveBeenCalledWith({
				headers: expect.any(Headers),
				body: { code: "000000", trustDevice: false },
			});
			await db.update(authRateLimits).set({ lastRequest: Date.now() - 61_000 });
			const request = post("/virtool-session/challenge", {
				method: "totp",
				code: await getCurrentTotpCode(),
			});
			request.headers.set("cookie", cookie);
			expect((await auth.handler(request)).status).toBe(200);
			expect(totp).toHaveBeenCalledTimes(3);
		} finally {
			password.mockRestore();
			totp.mockRestore();
		}
	});

	it("refuses a password from a user with TOTP before it checks the password", async () => {
		const { cookie } = await signInForReplacement();
		await startTotpEnrollment(cookie);
		await db.update(authTwoFactors).set({ verified: true });
		const password = vi.spyOn(auth.api, "verifyPassword");
		try {
			const request = post("/virtool-session/challenge", {
				method: "password",
				password: LEGACY_PASSWORD,
			});
			request.headers.set("cookie", cookie);
			const response = await auth.handler(request);

			expect(response.status).toBe(400);
			expect(await response.json()).toMatchObject({
				code: "SECOND_FACTOR_REQUIRED",
			});
			expect(password).not.toHaveBeenCalled();
		} finally {
			password.mockRestore();
		}
		expect(
			await db
				.select()
				.from(authRateLimits)
				.where(like(authRateLimits.key, "virtool:step-up:user:%")),
		).toEqual([]);
	});

	it("accepts a password from a user without a second factor", async () => {
		const { cookie } = await signInForReplacement();
		const request = post("/virtool-session/challenge", {
			method: "password",
			password: LEGACY_PASSWORD,
		});
		request.headers.set("cookie", cookie);

		expect((await auth.handler(request)).status).toBe(200);
	});

	it("shares the challenge budget across instances under concurrent requests", async () => {
		const { cookie } = await signInForReplacement();
		const connection = database.connect();
		const otherAuth = createAuth({
			db: connection.db,
			publicOrigin: ORIGIN,
			webauthnRpId: "virtool.test",
			secret: "test-auth-secret-test-auth-secret",
		});
		try {
			const responses = await Promise.all(
				Array.from({ length: 10 }, async (_, index) => {
					const request = post("/virtool-session/challenge", {
						method: "totp",
						code: "000000",
					});
					request.headers.set("cookie", cookie);
					return (index % 2 === 0 ? auth : otherAuth).handler(request);
				}),
			);
			expect(responses.map((response) => response.status).sort()).toEqual([
				400, 400, 400, 400, 400, 429, 429, 429, 429, 429,
			]);
		} finally {
			await connection.close();
		}
	});

	it("keeps challenge budgets separate by client IP", async () => {
		const { cookie } = await signInForReplacement();
		for (const ip of [
			"192.0.2.1",
			"192.0.2.1",
			"192.0.2.1",
			"192.0.2.1",
			"192.0.2.1",
			"192.0.2.1",
			"192.0.2.2",
		]) {
			const request = post("/virtool-session/challenge", {
				method: "totp",
				code: "000000",
			});
			request.headers.set("cookie", cookie);
			request.headers.set("x-forwarded-for", ip);
			const response = await auth.handler(request);
			if (ip === "192.0.2.2") {
				expect(response.status).toBe(400);
			}
		}
		const request = post("/virtool-session/challenge", {
			method: "totp",
			code: "000000",
		});
		request.headers.set("cookie", cookie);
		request.headers.set("x-forwarded-for", "192.0.2.1");
		expect((await auth.handler(request)).status).toBe(429);
	});

	function challenge(cookie: string, body: unknown, ip: string) {
		const request = post("/virtool-session/challenge", body);
		request.headers.set("cookie", cookie);
		request.headers.set("x-forwarded-for", ip);
		return auth.handler(request);
	}

	async function spendFailures(
		cookie: string,
		count: number,
		body: unknown = { method: "password", password: "wrong-password" },
	): Promise<void> {
		for (let attempt = 0; attempt < count; attempt++) {
			const response = await challenge(cookie, body, `198.51.100.${attempt}`);
			expect(response.status).toBeGreaterThanOrEqual(400);
			expect(response.status).toBeLessThan(429);
		}
	}

	it("locks password challenges after failures from any address", async () => {
		const { cookie } = await signInForReplacement();
		await spendFailures(cookie, 10);

		const password = await challenge(
			cookie,
			{ method: "password", password: LEGACY_PASSWORD },
			"203.0.113.1",
		);
		expect(password.status).toBe(429);
		expect(await password.json()).toMatchObject({ code: "STEP_UP_LOCKED" });
	});

	it("locks TOTP challenges after failures from any address", async () => {
		const { cookie } = await signInForReplacement();
		await startTotpEnrollment(cookie);
		await db.update(authTwoFactors).set({ verified: true });
		await spendFailures(cookie, 10, { method: "totp", code: "000000" });

		const totp = await challenge(
			cookie,
			{ method: "totp", code: await getCurrentTotpCode() },
			"203.0.113.1",
		);
		expect(totp.status).toBe(429);
		expect(await totp.json()).toMatchObject({ code: "STEP_UP_LOCKED" });
	});

	it("releases the lock after the window", async () => {
		const { cookie } = await signInForReplacement();
		await spendFailures(cookie, 10);
		await db.update(authRateLimits).set({ lastRequest: Date.now() - 901_000 });

		const response = await challenge(
			cookie,
			{ method: "password", password: LEGACY_PASSWORD },
			"203.0.113.1",
		);
		expect(response.status).toBe(200);
	});

	it("gives the failure budget back after a correct proof", async () => {
		const { cookie } = await signInForReplacement();
		await spendFailures(cookie, 1);
		// Each failure costs a password hash, so the budget is set, not spent.
		await db
			.update(authRateLimits)
			.set({ count: 9 })
			.where(like(authRateLimits.key, "virtool:step-up:user:%"));

		const response = await challenge(
			cookie,
			{ method: "password", password: LEGACY_PASSWORD },
			"203.0.113.1",
		);
		expect(response.status).toBe(200);

		await spendFailures(cookie, 1);
	});

	it("refuses a TOTP code that step-up already accepted", async () => {
		const { cookie } = await signInForReplacement();
		await startTotpEnrollment(cookie);
		await db.update(authTwoFactors).set({ verified: true });
		const body = { method: "totp", code: await getCurrentTotpCode() };

		expect((await challenge(cookie, body, "203.0.113.1")).status).toBe(200);

		const reused = await challenge(cookie, body, "203.0.113.2");
		expect(reused.status).toBe(401);
		expect(await reused.json()).toMatchObject({ code: "INVALID_CODE" });
	});

	it("accepts one of two concurrent uses of a TOTP code", async () => {
		const { cookie } = await signInForReplacement();
		await startTotpEnrollment(cookie);
		await db.update(authTwoFactors).set({ verified: true });
		const body = { method: "totp", code: await getCurrentTotpCode() };

		const responses = await Promise.all([
			challenge(cookie, body, "203.0.113.1"),
			challenge(cookie, body, "203.0.113.2"),
		]);
		expect(responses.map((response) => response.status).sort()).toEqual([
			200, 401,
		]);
	});

	it("counts a reused TOTP code as a failure", async () => {
		const { cookie } = await signInForReplacement();
		await startTotpEnrollment(cookie);
		await db.update(authTwoFactors).set({ verified: true });
		const body = { method: "totp", code: await getCurrentTotpCode() };
		await challenge(cookie, body, "203.0.113.1");

		await spendFailures(cookie, 9, { method: "totp", code: "000000" });
		expect((await challenge(cookie, body, "203.0.113.2")).status).toBe(401);

		const locked = await challenge(cookie, body, "203.0.113.3");
		expect(locked.status).toBe(429);
	});

	it("creates a fresh replacement and revokes the old session", async () => {
		const { cookie, session: oldSession } = await signInForReplacement();

		const userAgent =
			"Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0";
		const result = await auth.api.createStepUpSession({
			headers: new Headers({
				cookie,
				origin: ORIGIN,
				"user-agent": userAgent,
				"x-forwarded-for": "192.0.2.10",
			}),
			returnHeaders: true,
		});
		const sessions = await db.select().from(authSessions);

		expect(sessions).toHaveLength(1);
		expect(sessions[0]?.id).toBe(Number(result.response.sessionId));
		expect(sessions[0]?.id).not.toBe(oldSession.id);
		expect(sessions[0]?.createdAt.getTime()).toBeGreaterThanOrEqual(
			oldSession.createdAt.getTime(),
		);
		expect(sessions[0]?.ipAddress).toBe("192.0.2.10");
		expect(sessions[0]?.userAgent).toBe(userAgent);
		expect(sessions[0]?.replacementForSessionId).toBeNull();
		expect(result.headers.get("set-cookie")).toContain(
			"better-auth.session_token=",
		);
	});

	it("preserves the replacement during concurrent all-other revocation", async () => {
		const { cookie, session: oldSession } = await signInForReplacement();
		const results = await Promise.allSettled([
			auth.api.createStepUpSession({
				headers: new Headers({ cookie, origin: ORIGIN }),
			}),
			revokeOtherActiveBrowserSessions(db, oldSession.userId, oldSession.id),
		]);
		const sessions = await db.select().from(authSessions);

		expect(results[0].status).toBe("fulfilled");
		if (results[1].status === "rejected") {
			expect(results[1].reason).toBeInstanceOf(BrowserSessionEndedError);
		}
		expect(sessions).toHaveLength(1);
		expect(sessions[0]?.id).not.toBe(oldSession.id);
		expect(sessions[0]?.replacementForSessionId).toBeNull();
	});

	it("replaces a valid session older than the freshness window", async () => {
		const { cookie, session: oldSession } = await signInForReplacement();
		const staleCreatedAt = new Date(
			Date.now() - (SESSION_FRESH_AGE_SECONDS + 1) * 1000,
		);
		await db
			.update(authSessions)
			.set({ createdAt: staleCreatedAt })
			.where(eq(authSessions.id, oldSession.id));

		const result = await auth.api.createStepUpSession({
			headers: new Headers({ cookie, origin: ORIGIN }),
		});

		expect(Number(result.sessionId)).not.toBe(oldSession.id);
		expect(await db.select().from(authSessions)).toHaveLength(1);
	});

	it("keeps exactly one durable winner across concurrent replacements", async () => {
		const { cookie, session: oldSession } = await signInForReplacement();
		const headers = new Headers({ cookie, origin: ORIGIN });

		const results = await Promise.allSettled([
			auth.api.createStepUpSession({ headers }),
			auth.api.createStepUpSession({ headers }),
		]);
		const sessions = await db.select().from(authSessions);

		expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(
			1,
		);
		expect(results.filter(({ status }) => status === "rejected")).toHaveLength(
			1,
		);
		expect(sessions).toHaveLength(1);
		expect(sessions[0]?.id).not.toBe(oldSession.id);
	});
});

describe("virtool account state", () => {
	it("refuses a deactivated user with the wrong-password response", async () => {
		silenceLogs();
		await seedMigratedUser(LEGACY_HASH, { active: false });

		const response = await auth.handler(
			post("/sign-in/username", {
				username: "alice",
				password: LEGACY_PASSWORD,
			}),
		);

		const wrong = await auth.handler(
			post("/sign-in/username", {
				username: "alice",
				password: "not-the-password",
			}),
		);

		expect(response.status).toBe(401);
		expect(await response.json()).toEqual(await wrong.json());
		expect(await db.select().from(authSessions)).toHaveLength(0);
	});

	it("refuses a wrong password with the invalid username or password code", async () => {
		silenceLogs();
		await seedMigratedUser(LEGACY_HASH);

		const response = await auth.handler(
			post("/sign-in/username", {
				username: "alice",
				password: "not-the-password",
			}),
		);

		expect(response.status).toBe(401);
		expect(await response.json()).toMatchObject({
			code: "INVALID_USERNAME_OR_PASSWORD",
		});
		expect(await db.select().from(authSessions)).toHaveLength(0);
	});

	it("refuses a deactivated user with two-factor enabled before any challenge", async () => {
		await seedMigratedUser(LEGACY_HASH, { active: false });
		await db.update(users).set({ twoFactorEnabled: true });

		const response = await auth.handler(
			post("/sign-in/username", {
				username: "alice",
				password: LEGACY_PASSWORD,
			}),
		);

		expect(response.status).toBe(401);
		expect(await response.json()).toMatchObject({
			code: "INVALID_USERNAME_OR_PASSWORD",
		});
	});

	// A completion transaction moves the account out of `pending` before its
	// caller mints any session, so an ordinary session can only ever be issued
	// to an account that is already eligible for one.
	it("refuses an account that has not completed setup", async () => {
		await seedMigratedUser(LEGACY_HASH, { lifecycleState: "pending" });

		const response = await auth.handler(
			post("/sign-in/username", {
				username: "alice",
				password: LEGACY_PASSWORD,
			}),
		);

		expect(response.status).toBe(401);
		expect(await response.json()).toMatchObject({
			code: "INVALID_USERNAME_OR_PASSWORD",
		});
		expect(await db.select().from(authSessions)).toHaveLength(0);
	});
});

describe("the integer user id", () => {
	it("leaves users.id to the identity column", async () => {
		const first = await seedMigratedUser();

		await db.delete(users);

		const second = await seedMigratedUser();

		expect(typeof first).toBe("number");
		expect(second).toBeGreaterThan(first);
	});
});

describe("createAuthRequestHandler during an outage", () => {
	const outage = Object.assign(new Error("write CONNECT_TIMEOUT"), {
		code: "CONNECT_TIMEOUT",
	});
	const unreachable = {
		execute: vi.fn().mockRejectedValue(outage),
	} as unknown as Db;
	const request = new Request(`${ORIGIN}${AUTH_BASE_PATH}/two-factor/enable`, {
		method: "POST",
	});

	it("surfaces the outage behind a bare 500", async () => {
		const failing = {
			api: { getSession: vi.fn().mockResolvedValue(null) },
			handler: vi.fn().mockResolvedValue(new Response(null, { status: 500 })),
		} as unknown as ReturnType<typeof createAuth>;

		await expect(
			createAuthRequestHandler(unreachable, failing)(request.clone()),
		).rejects.toBe(outage);
	});

	it("surfaces the outage behind a failed session read", async () => {
		const failing = {
			api: {
				getSession: vi
					.fn()
					.mockRejectedValue(new Error("Failed to get session")),
			},
			handler: vi.fn(),
		} as unknown as ReturnType<typeof createAuth>;

		await expect(
			createAuthRequestHandler(unreachable, failing)(request.clone()),
		).rejects.toBe(outage);
	});

	it("passes a server error through when the database is reachable", async () => {
		const failing = {
			api: { getSession: vi.fn().mockResolvedValue(null) },
			handler: vi.fn().mockResolvedValue(new Response(null, { status: 500 })),
		} as unknown as ReturnType<typeof createAuth>;

		const response = await createAuthRequestHandler(
			db,
			failing,
		)(request.clone());

		expect(response.status).toBe(500);
	});
});
