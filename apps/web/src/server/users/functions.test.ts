import {
	CLIENT_ERROR_NAME,
	COMMON_PASSWORD_MESSAGE,
	DEFAULT_MINIMUM_PASSWORD_LENGTH,
	formatMinimumPasswordLengthMessage,
} from "@virtool/contracts";
import type { Db } from "@virtool/data/db/pg";
import {
	authAccounts,
	authSessions,
	authTwoFactors,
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
import { silenceLogs } from "../test/silenceLogs";

const getRequest = vi.fn();
const setCookie = vi.fn();
const createRemediationSession = vi.fn();
let currentUserId: number | null = null;
let currentSessionId: number | null = null;

vi.mock("@tanstack/react-start/server", () => ({
	deleteCookie: vi.fn(),
	getCookie: vi.fn(),
	getRequest,
	setCookie,
}));

vi.mock("@sentry/tanstackstart-react", () => ({
	captureException: vi.fn(),
	setUser: vi.fn(),
	setContext: vi.fn(),
}));

vi.mock("../auth/instance", () => ({
	auth: {
		api: {
			getSession: vi.fn(async () =>
				currentUserId === null || currentSessionId === null
					? null
					: {
							session: { id: currentSessionId },
							user: { id: currentUserId },
						},
			),
			createRemediationSession,
		},
	},
}));

// `createTestDatabase` imports this module, so the factory runs during the
// import phase — before a plain `const` would be initialised.
const emit = vi.hoisted(() => vi.fn());
vi.mock("@virtool/data/events/emit", () => ({
	createEmitter: vi.fn(),
	emit,
}));

// The handlers read the `db` singleton at module scope. A getter defers the
// read until a handler actually runs, by which point beforeAll has pointed it
// at this file's isolated database.
let db: Db;
vi.mock("../composition", () => ({
	client: {},
	get db() {
		return db;
	},
}));

const handlers = (await import(
	"./functions.ts?tss-serverfn-split"
)) as SplitServerFnModule;
const { hashPassword, verifyPassword } = await import(
	"@virtool/data/auth/password"
);
const { seedSession, seedUser } = await import(
	"@virtool/data/auth/test/fixtures"
);
const { SESSION_FRESH_AGE_SECONDS } = await import("../auth/freshness");
const { SessionNotFreshError } = await import("../auth/policy");

let database: TestDatabase;

beforeAll(async () => {
	database = await createTestDatabase();
	db = database.db;
}, 60_000);

afterAll(async () => {
	await database.drop();
});

beforeEach(async () => {
	vi.clearAllMocks();
	currentUserId = null;
	currentSessionId = null;
	await db.delete(authSessions);
	await db.delete(users);
	getRequest.mockReturnValue(
		new Request("https://virtool.test/_serverFn/test"),
	);
});

/**
 * Authenticate the next call as a freshly seeded user holding `password`, and
 * return its id alongside the session that authenticates it.
 */
async function signIn(password = "old_password_123") {
	const hashed = await hashPassword(password);
	const userId = await seedUser(db, { password: hashed });
	const now = new Date();
	await db
		.update(users)
		.set({ authMigratedAt: now })
		.where(eq(users.id, userId));
	await db.insert(authAccounts).values({
		accountId: String(userId),
		providerId: "credential",
		userId,
		password: hashed.toString("utf8"),
		createdAt: now,
		updatedAt: now,
	});
	const session = await seedSession(db, userId);
	currentUserId = userId;
	currentSessionId = session.sessionId;

	return { session, userId };
}

function call(name: string, data?: unknown) {
	return callServerFn(handlers, name, data);
}

async function readUser(userId: number) {
	const [row] = await db.select().from(users).where(eq(users.id, userId));
	return row;
}

describe("updateAccountUsernameFn", () => {
	it("changes the username for a fresh session", async () => {
		const { userId } = await signIn();

		await call("updateAccountUsernameFn", { username: "renamed" });

		expect((await readUser(userId))?.username).toBe("renamed");
	});

	it("stores a mixed-case username in lowercase", async () => {
		const { userId } = await signIn();

		await call("updateAccountUsernameFn", { username: " Renamed " });

		expect((await readUser(userId))?.username).toBe("renamed");
	});

	it("refuses to change the username for a stale session", async () => {
		const { userId } = await signIn();
		const { username } = (await readUser(userId)) ?? {};
		await db.update(authSessions).set({
			createdAt: new Date(Date.now() - (SESSION_FRESH_AGE_SECONDS * 1000 + 1)),
		});

		await expect(
			call("updateAccountUsernameFn", { username: "renamed" }),
		).rejects.toBeInstanceOf(SessionNotFreshError);
		expect((await readUser(userId))?.username).toBe(username);
	});
});

describe("changePassword", () => {
	it("hands the browser the session that replaces the revoked one", async () => {
		const { userId } = await signIn();

		await call("changePasswordFn", {
			oldPassword: "old_password_123",
			password: "new_password_123",
		});

		const rows = await db
			.select()
			.from(authSessions)
			.where(eq(authSessions.userId, userId));

		expect(rows).toHaveLength(0);
		expect(createRemediationSession).toHaveBeenCalledWith(
			expect.objectContaining({ body: { userId } }),
		);
	});

	// An open administrator view needs the account change invalidation.
	it("publishes a users update so an open administrator view refreshes", async () => {
		const { userId } = await signIn();

		await call("changePasswordFn", {
			oldPassword: "old_password_123",
			password: "new_password_123",
		});

		expect(emit).toHaveBeenCalledWith("users", userId, "update");
	});

	it("responds with 400 for a wrong old password and sets no cookies", async () => {
		const { userId } = await signIn();

		await expect(
			call("changePasswordFn", {
				oldPassword: "wrong_password_123",
				password: "new_password_123",
			}),
		).rejects.toMatchObject({
			name: CLIENT_ERROR_NAME,
			message: "Invalid credentials",
			status: 400,
		});

		expect(setCookie).not.toHaveBeenCalled();
		expect(
			await verifyPassword(
				"old_password_123",
				(await readUser(userId))?.password as Buffer,
			),
		).toBe(true);
	});

	it("responds with 400 for a password shorter than the configured minimum", async () => {
		const { userId } = await signIn();

		await expect(
			call("changePasswordFn", {
				oldPassword: "old_password_123",
				password: "short",
			}),
		).rejects.toMatchObject({
			name: CLIENT_ERROR_NAME,
			message: formatMinimumPasswordLengthMessage(
				DEFAULT_MINIMUM_PASSWORD_LENGTH,
			),
			status: 400,
		});

		expect(setCookie).not.toHaveBeenCalled();
		expect(
			await verifyPassword(
				"old_password_123",
				(await readUser(userId))?.password as Buffer,
			),
		).toBe(true);
	});

	it("responds with 400 for a common password", async () => {
		await signIn();

		await expect(
			call("changePasswordFn", {
				oldPassword: "old_password_123",
				password: "1qaz2wsx3edc4rfv",
			}),
		).rejects.toMatchObject({
			name: CLIENT_ERROR_NAME,
			message: COMMON_PASSWORD_MESSAGE,
			status: 400,
		});
	});
});

describe("resetUserTotpFn", () => {
	async function signInAdministrator(role: "full" | "users" = "full") {
		const { session, userId } = await signIn();
		await db
			.update(users)
			.set({ administratorRole: role })
			.where(eq(users.id, userId));
		return { session, userId };
	}

	async function seedEnrolledUser() {
		const userId = await seedUser(db, { username: "bob" });
		await db.insert(authTwoFactors).values({
			backupCodes: "encrypted",
			secret: "secret",
			userId,
		});
		await db
			.update(users)
			.set({ twoFactorEnabled: true })
			.where(eq(users.id, userId));
		await seedSession(db, userId);
		return userId;
	}

	it("removes the target's factor and sessions and keeps the caller's", async () => {
		silenceLogs();
		const { session } = await signInAdministrator();
		const targetId = await seedEnrolledUser();

		const user = await call("resetUserTotpFn", { userId: targetId });

		expect(user).toMatchObject({ id: targetId, twoFactorEnabled: false });
		expect(
			await db
				.select()
				.from(authTwoFactors)
				.where(eq(authTwoFactors.userId, targetId)),
		).toHaveLength(0);
		const remaining = await db.select().from(authSessions);
		expect(remaining.map((row) => row.id)).toEqual([session.sessionId]);
		expect(emit).toHaveBeenCalledWith("users", targetId, "update");
	});

	it("refuses the caller's own account", async () => {
		silenceLogs();
		const { userId } = await signInAdministrator();

		await expect(call("resetUserTotpFn", { userId })).rejects.toMatchObject({
			name: CLIENT_ERROR_NAME,
			message: "Cannot reset own two-factor authentication",
			status: 400,
		});
	});

	it("refuses an administrator without the full role", async () => {
		silenceLogs();
		await signInAdministrator("users");
		const targetId = await seedEnrolledUser();

		await expect(call("resetUserTotpFn", { userId: targetId })).rejects.toThrow(
			"Forbidden",
		);
		expect(
			await db
				.select()
				.from(authTwoFactors)
				.where(eq(authTwoFactors.userId, targetId)),
		).toHaveLength(1);
	});

	it("responds with 404 for an unknown user", async () => {
		silenceLogs();
		await signInAdministrator();

		await expect(
			call("resetUserTotpFn", { userId: 999_999 }),
		).rejects.toMatchObject({
			name: CLIENT_ERROR_NAME,
			message: "User not found.",
			status: 404,
		});
	});

	it("responds with 409 for a user with no factor", async () => {
		silenceLogs();
		await signInAdministrator();
		const targetId = await seedUser(db, { username: "bob" });

		await expect(
			call("resetUserTotpFn", { userId: targetId }),
		).rejects.toMatchObject({
			name: CLIENT_ERROR_NAME,
			message: "User has no two-factor authentication.",
			status: 409,
		});
	});
});

describe("revokeUserAccessFn", () => {
	async function signInAdministrator(role: "full" | "users") {
		const { session, userId } = await signIn();
		await db
			.update(users)
			.set({ administratorRole: role })
			.where(eq(users.id, userId));
		return { session, userId };
	}

	async function seedTarget(administratorRole: "base" | null = null) {
		const userId = await seedUser(db, { administratorRole, username: "bob" });
		await seedSession(db, userId);
		return userId;
	}

	it("ends the target's sessions and keeps the caller's", async () => {
		silenceLogs();
		const { session } = await signInAdministrator("users");
		const targetId = await seedTarget();

		const user = await call("revokeUserAccessFn", { userId: targetId });

		expect(user).toMatchObject({ id: targetId, twoFactorEnabled: false });
		const remaining = await db.select().from(authSessions);
		expect(remaining.map((row) => row.id)).toEqual([session.sessionId]);
		expect(emit).toHaveBeenCalledWith("users", targetId, "update");
	});

	it("refuses the caller's own account", async () => {
		silenceLogs();
		const { userId } = await signInAdministrator("full");

		await expect(call("revokeUserAccessFn", { userId })).rejects.toMatchObject({
			name: CLIENT_ERROR_NAME,
			message: "Cannot revoke own access",
			status: 400,
		});
	});

	it("refuses an administrator target without the full role", async () => {
		silenceLogs();
		await signInAdministrator("users");
		const targetId = await seedTarget("base");

		await expect(
			call("revokeUserAccessFn", { userId: targetId }),
		).rejects.toThrow("Forbidden");
		expect(
			await db
				.select()
				.from(authSessions)
				.where(eq(authSessions.userId, targetId)),
		).toHaveLength(1);
	});

	it("lets a full administrator revoke an administrator", async () => {
		silenceLogs();
		await signInAdministrator("full");
		const targetId = await seedTarget("base");

		await call("revokeUserAccessFn", { userId: targetId });

		expect(
			await db
				.select()
				.from(authSessions)
				.where(eq(authSessions.userId, targetId)),
		).toHaveLength(0);
	});

	it("responds with 409 for the last full administrator", async () => {
		silenceLogs();
		const { userId } = await signInAdministrator("full");
		// Another full administrator must issue the revocation, so the caller is
		// left out of the count the only way a live session allows.
		await db
			.update(users)
			.set({ accessRevokedAt: new Date() })
			.where(eq(users.id, userId));
		const targetId = await seedUser(db, {
			administratorRole: "full",
			username: "bob",
		});

		await expect(
			call("revokeUserAccessFn", { userId: targetId }),
		).rejects.toMatchObject({
			name: CLIENT_ERROR_NAME,
			message: "Cannot remove the last full administrator.",
			status: 409,
		});
	});

	it("responds with 404 for an unknown user", async () => {
		silenceLogs();
		await signInAdministrator("full");

		await expect(
			call("revokeUserAccessFn", { userId: 999_999 }),
		).rejects.toMatchObject({
			name: CLIENT_ERROR_NAME,
			message: "User not found.",
			status: 404,
		});
	});

	it("responds with 409 for a pending account", async () => {
		silenceLogs();
		await signInAdministrator("full");
		const targetId = await seedUser(db, {
			username: "bob",
			lifecycleState: "pending",
		});

		await expect(
			call("revokeUserAccessFn", { userId: targetId }),
		).rejects.toMatchObject({
			name: CLIENT_ERROR_NAME,
			status: 409,
		});
	});
});

describe("updateUserFn", () => {
	it("refuses to deactivate the caller's own account", async () => {
		silenceLogs();
		const { session, userId } = await signIn();
		await db
			.update(users)
			.set({ administratorRole: "full" })
			.where(eq(users.id, userId));
		// With a second full administrator, only the own-account rule can refuse.
		await seedUser(db, { administratorRole: "full", username: "bob" });

		await expect(
			call("updateUserFn", { userId, active: false }),
		).rejects.toMatchObject({
			name: CLIENT_ERROR_NAME,
			message: "Cannot deactivate own account",
			status: 400,
		});

		expect((await readUser(userId))?.active).toBe(true);
		const sessions = await db.select().from(authSessions);
		expect(sessions.map((row) => row.id)).toEqual([session.sessionId]);
	});

	it("lets an administrator change their own username", async () => {
		const { userId } = await signIn();
		await db
			.update(users)
			.set({ administratorRole: "full" })
			.where(eq(users.id, userId));

		await call("updateUserFn", { userId, username: "renamed" });

		expect((await readUser(userId))?.username).toBe("renamed");
	});
});

describe("setAdministratorRoleFn", () => {
	it("refuses the caller's own account", async () => {
		silenceLogs();
		const { userId } = await signIn();
		await db
			.update(users)
			.set({ administratorRole: "full" })
			.where(eq(users.id, userId));

		await expect(
			call("setAdministratorRoleFn", { userId, role: null }),
		).rejects.toMatchObject({
			name: CLIENT_ERROR_NAME,
			message: "Cannot change own role",
			status: 400,
		});
	});
});

describe("user operations on an administrator", () => {
	it.each([
		["updateUserFn", { active: false }],
		["getInvitationFn", {}],
		["regenerateInvitationFn", {}],
		["deletePendingUserFn", {}],
	])("%s refuses a caller without the full role", async (name, values) => {
		silenceLogs();
		const { userId } = await signIn();
		await db
			.update(users)
			.set({ administratorRole: "users" })
			.where(eq(users.id, userId));
		const targetId = await seedUser(db, {
			administratorRole: "base",
			username: "bob",
		});

		await expect(call(name, { userId: targetId, ...values })).rejects.toThrow(
			"Forbidden",
		);
	});

	it("createUserFn refuses a caller without the full role", async () => {
		silenceLogs();
		const { userId } = await signIn();
		await db
			.update(users)
			.set({ administratorRole: "users" })
			.where(eq(users.id, userId));

		await expect(
			call("createUserFn", {
				administratorRole: "base",
				deliveryIntent: "copy_only",
				email: "bob@virtool.test",
			}),
		).rejects.toThrow("Forbidden");
	});
});
