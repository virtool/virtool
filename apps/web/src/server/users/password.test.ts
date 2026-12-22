import { FORBIDDEN_ERROR_NAME } from "@virtool/contracts";
import { hashPassword } from "@virtool/data/auth/password";
import { seedSession, seedUser } from "@virtool/data/auth/test/fixtures";
import type { Db } from "@virtool/data/db/pg";
import {
	authAccounts,
	authRateLimits,
	authSessions,
} from "@virtool/data/db/schema/auth";
import { users } from "@virtool/data/db/schema/users";
import {
	createTestDatabase,
	type TestDatabase,
} from "@virtool/data/db/test/fixtures";
import { eq } from "drizzle-orm";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { callServerFn, type SplitServerFnModule } from "../test/serverFn";

const ORIGIN = "http://localhost";

const cookies = new Map<string, string>();
const getRequest = vi.fn(
	() =>
		new Request(`${ORIGIN}/_serverFn/test`, {
			headers: {
				origin: ORIGIN,
				cookie: [...cookies]
					.map(([key, value]) => `${key}=${value}`)
					.join("; "),
			},
		}),
);

vi.mock("@tanstack/react-start/server", () => ({
	getRequest,
	getCookie: (key: string) => cookies.get(key),
	setCookie: (key: string, value: string, options?: { maxAge?: number }) => {
		if (options?.maxAge === 0) {
			cookies.delete(key);
		} else {
			cookies.set(key, value);
		}
	},
	deleteCookie: (key: string) => {
		cookies.delete(key);
	},
}));

vi.mock("@sentry/tanstackstart-react", () => ({
	captureException: vi.fn(),
	setUser: vi.fn(),
	setContext: vi.fn(),
}));

let db: Db;
let auth: ReturnType<typeof import("../auth/betterAuth").createAuth>;

vi.mock("../composition", () => ({
	get db() {
		return db;
	},
}));

vi.mock("../auth/instance", () => ({
	get auth() {
		return auth;
	},
}));

const { createAuth } = await import("../auth/betterAuth");
const { assertTotpEnrollment, sessionCookie, totp } = await import(
	"../auth/test/fixtures"
);
const handlers = (await import(
	"./functions.ts?tss-serverfn-split"
)) as SplitServerFnModule;

const OLD_PASSWORD = "old_password_123";
const NEW_PASSWORD = "new_password_123";

let database: TestDatabase;

beforeAll(async () => {
	database = await createTestDatabase();
	db = database.db;
	auth = createAuth({
		db,
		publicOrigin: ORIGIN,
		webauthnRpId: "localhost",
		secret: "test-auth-secret-test-auth-secret",
	});
}, 60_000);

afterAll(async () => {
	await database.drop();
});

beforeEach(async () => {
	cookies.clear();
	vi.clearAllMocks();
	await db.delete(authRateLimits);
	await db.delete(users);
});

async function signInMigratedUser() {
	const hashed = await hashPassword(OLD_PASSWORD);
	const userId = await seedUser(db, { password: hashed });
	const now = new Date();
	await db
		.update(users)
		.set({ authMigratedAt: now, username: "alice" })
		.where(eq(users.id, userId));
	await db.insert(authAccounts).values({
		accountId: String(userId),
		providerId: "credential",
		userId,
		password: hashed.toString("utf8"),
		createdAt: now,
		updatedAt: now,
	});
	const session = await seedSession(db, userId, {
		expiresAt: new Date(Date.now() + 60 * 60_000),
	});
	const [name, value] = sessionCookie(session).split("=");
	cookies.set(name ?? "", value ?? "");
	return userId;
}

async function getSessionUserId() {
	const session = await auth.api.getSession({
		headers: getRequest().headers,
		query: { disableCookieCache: true },
	});
	return session ? Number(session.user.id) : null;
}

it("keeps a user without TOTP signed in after a password change", async () => {
	const userId = await signInMigratedUser();

	await callServerFn(handlers, "changePasswordFn", {
		oldPassword: OLD_PASSWORD,
		password: NEW_PASSWORD,
	});

	expect(await getSessionUserId()).toBe(userId);
});

it("keeps a TOTP-enrolled user signed in after a password change", async () => {
	const userId = await signInMigratedUser();
	const { totpURI } = assertTotpEnrollment(
		await auth.api.enableTwoFactor({
			headers: getRequest().headers,
			body: { password: OLD_PASSWORD },
		}),
	);
	await auth.api.verifyTOTP({
		headers: getRequest().headers,
		body: { code: totp(totpURI) },
	});
	expect(await getSessionUserId()).toBe(userId);

	await callServerFn(handlers, "changePasswordFn", {
		oldPassword: OLD_PASSWORD,
		password: NEW_PASSWORD,
	});

	expect(await getSessionUserId()).toBe(userId);
	expect(
		await db.select().from(authSessions).where(eq(authSessions.userId, userId)),
	).toHaveLength(1);
});

describe("changeRequiredPasswordFn", () => {
	async function signInRestrictedUser() {
		const userId = await signInMigratedUser();
		await db
			.update(users)
			.set({ passwordChangeRequired: true })
			.where(eq(users.id, userId));
		// Older than a recent-authentication check allows.
		await db
			.update(authSessions)
			.set({ createdAt: new Date(Date.now() - 60 * 60_000) });
		return userId;
	}

	function change(oldPassword: string, password = NEW_PASSWORD) {
		return callServerFn(handlers, "changeRequiredPasswordFn", {
			oldPassword,
			password,
		});
	}

	it("replaces the password, lifts the restriction, and keeps the user signed in", async () => {
		const userId = await signInRestrictedUser();

		await change(OLD_PASSWORD);

		const [user] = await db.select().from(users).where(eq(users.id, userId));
		expect(user?.passwordChangeRequired).toBe(false);
		expect(await getSessionUserId()).toBe(userId);
	});

	it("refuses a new password that breaks the policy", async () => {
		const userId = await signInRestrictedUser();

		await expect(change(OLD_PASSWORD, "short")).rejects.toThrow(
			"Password must have at least",
		);

		const [user] = await db.select().from(users).where(eq(users.id, userId));
		expect(user?.passwordChangeRequired).toBe(true);
	});

	it("limits guesses of the current password", async () => {
		await signInRestrictedUser();

		for (let attempt = 0; attempt < 10; attempt += 1) {
			await expect(change("wrong")).rejects.toThrow("Invalid credentials");
		}

		await expect(change(OLD_PASSWORD)).rejects.toMatchObject({ status: 429 });
	});

	it("refuses a user who has no restriction", async () => {
		await signInMigratedUser();

		await expect(change(OLD_PASSWORD)).rejects.toMatchObject({
			name: FORBIDDEN_ERROR_NAME,
		});
	});
});
