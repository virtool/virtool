import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApiKey } from "../account/data";
import { hashPassword } from "../auth/password";
import {
	seedApiKey,
	seedSession,
	seedSetupSession,
	seedSetupToken,
	seedUser,
} from "../auth/test/fixtures";
import type { Db } from "../db/pg";
import { apiKeys } from "../db/schema/apiKeys";
import {
	authAccounts,
	authPasskeys,
	authSessions,
	authTwoFactors,
	authVerifications,
} from "../db/schema/auth";
import { groups } from "../db/schema/groups";
import { setupSessions, setupTokens } from "../db/schema/setup";
import { users } from "../db/schema/users";
import { createTestDatabase, type TestDatabase } from "../db/test/fixtures";
import { addToGroup, seedGroup } from "../groups/test/fixtures";
import { LastFullAdministratorError } from "./administrators";
import {
	GroupMembershipError,
	getUser,
	PendingAccountError,
	ServiceUsernameError,
	UserConflictError,
	UserNotFoundError,
} from "./data";
import {
	convertUserToServiceAccount,
	createServiceAccount,
	getServiceAccount,
	listServiceAccounts,
	ServiceAccountConversionForbiddenError,
	updateServiceAccount,
} from "./serviceAccounts";

let database: TestDatabase;
let db: Db;

beforeAll(async () => {
	database = await createTestDatabase();
	db = database.db;
}, 60_000);

afterAll(async () => {
	await database.drop();
});

beforeEach(async () => {
	await db.delete(authVerifications);
	await db.delete(users);
	await db.delete(groups);
});

async function readUser(userId: number) {
	const [row] = await db.select().from(users).where(eq(users.id, userId));
	if (!row) {
		throw new Error("user missing");
	}
	return row;
}

describe("createServiceAccount", () => {
	it("creates an account with groups and no credential", async () => {
		const groupId = await seedGroup(db, { name: "uploaders" });

		const account = await createServiceAccount(db, {
			username: "Uploader",
			groups: [groupId],
			primaryGroup: groupId,
		});

		expect(account).toMatchObject({
			active: true,
			username: "uploader",
			groups: [{ id: groupId }],
			primaryGroup: { id: groupId },
		});
		expect(await readUser(account.id)).toMatchObject({
			administratorRole: null,
			kind: "service",
			lastPasswordChange: null,
			lifecycleState: "normal",
			password: null,
		});
		expect(await db.select().from(authAccounts)).toHaveLength(0);
	});

	it("refuses a username in use", async () => {
		await seedUser(db, { username: "alice" });

		await expect(
			createServiceAccount(db, { username: "Alice" }),
		).rejects.toBeInstanceOf(UserConflictError);
	});

	it("refuses a username that API key authentication refuses", async () => {
		await expect(
			createServiceAccount(db, { username: "Job_runner" }),
		).rejects.toBeInstanceOf(ServiceUsernameError);
	});

	it("creates nothing when a group is unknown", async () => {
		await expect(
			createServiceAccount(db, { username: "uploader", groups: [999_999] }),
		).rejects.toBeInstanceOf(GroupMembershipError);

		expect(await db.select().from(users)).toHaveLength(0);
	});
});

describe("listServiceAccounts", () => {
	it("lists only service accounts, with deactivated ones", async () => {
		await seedUser(db, { username: "alice" });
		await seedUser(db, { kind: "system", username: "virtool" });
		await seedUser(db, { kind: "service", username: "zeta" });
		await seedUser(db, { active: false, kind: "service", username: "beta" });

		const accounts = await listServiceAccounts(db);

		expect(accounts.map(({ username }) => username)).toEqual(["beta", "zeta"]);
	});
});

describe("updateServiceAccount", () => {
	it("changes the username, groups, and activation", async () => {
		const userId = await seedUser(db, { kind: "service", username: "old" });
		const groupId = await seedGroup(db, { name: "uploaders" });

		const account = await updateServiceAccount(db, userId, {
			active: false,
			groups: [groupId],
			username: "new",
		});

		expect(account).toMatchObject({
			active: false,
			groups: [{ id: groupId }],
			username: "new",
		});
	});

	it("refuses a username that API key authentication refuses", async () => {
		const userId = await seedUser(db, { kind: "service", username: "old" });

		await expect(
			updateServiceAccount(db, userId, { username: "job_runner" }),
		).rejects.toBeInstanceOf(ServiceUsernameError);
	});

	it.each(["human", "system", "unknown"] as const)(
		"refuses to read or edit a %s principal",
		async (kind) => {
			const userId = await seedUser(db, { kind, username: kind });

			await expect(getServiceAccount(db, userId)).rejects.toBeInstanceOf(
				UserNotFoundError,
			);
			await expect(
				updateServiceAccount(db, userId, { active: false }),
			).rejects.toBeInstanceOf(UserNotFoundError);
			expect((await readUser(userId)).active).toBe(true);
		},
	);
});

describe("convertUserToServiceAccount", () => {
	let issuerId: number;

	beforeEach(async () => {
		issuerId = await seedUser(db, {
			administratorRole: "full",
			username: "admin",
		});
	});

	async function seedCredentialedUser(username: string): Promise<number> {
		const password = await hashPassword("original-password");
		const now = new Date();
		const userId = await seedUser(db, {
			authMigratedAt: now,
			email: `${username}@example.com`,
			password,
			username,
		});
		await db
			.update(users)
			.set({ emailVerified: true, twoFactorEnabled: true })
			.where(eq(users.id, userId));
		await Promise.all([
			db.insert(authAccounts).values({
				accountId: String(userId),
				createdAt: now,
				password: password.toString("utf8"),
				providerId: "credential",
				updatedAt: now,
				userId,
			}),
			db
				.insert(authTwoFactors)
				.values({ backupCodes: "encrypted", secret: "secret", userId }),
			db.insert(authPasskeys).values({
				backedUp: false,
				counter: 0,
				credentialID: `credential-${userId}`,
				deviceType: "singleDevice",
				publicKey: "key",
				userId,
			}),
			db.insert(authVerifications).values({
				createdAt: now,
				expiresAt: new Date(now.getTime() + 60_000),
				identifier: `trust-device-${userId}`,
				updatedAt: now,
				value: String(userId),
			}),
			seedApiKey(db, userId),
			seedSession(db, userId),
			seedSetupSession(db, userId, "email_remediation"),
			seedSetupToken(db, userId, "administrator_recovery"),
		]);
		return userId;
	}

	it("removes every credential of the user and no one else's", async () => {
		const userId = await seedCredentialedUser("uploader");
		const otherId = await seedCredentialedUser("bob");

		await convertUserToServiceAccount(db, userId, issuerId);

		for (const table of [
			apiKeys,
			authAccounts,
			authPasskeys,
			authSessions,
			authTwoFactors,
			setupSessions,
			setupTokens,
		]) {
			const rows = await db.select({ userId: table.userId }).from(table);
			expect(rows).toEqual([{ userId: otherId }]);
		}
		const verifications = await db.select().from(authVerifications);
		expect(verifications.map((row) => row.value)).toEqual([String(otherId)]);
	});

	it("keeps the id, username, and groups", async () => {
		const userId = await seedCredentialedUser("uploader");
		const groupId = await seedGroup(db, { name: "uploaders" });
		await addToGroup(db, userId, groupId);

		const account = await convertUserToServiceAccount(db, userId, issuerId);

		expect(account).toMatchObject({
			active: true,
			groups: [{ id: groupId }],
			id: userId,
			username: "uploader",
		});
		expect(await readUser(userId)).toMatchObject({
			email: "",
			emailVerified: false,
			kind: "service",
			lastPasswordChange: null,
			password: null,
		});
		await expect(getUser(db, userId)).rejects.toBeInstanceOf(UserNotFoundError);
	});

	it("lets the converted account hold a new API key", async () => {
		const userId = await seedCredentialedUser("uploader");
		await convertUserToServiceAccount(db, userId, issuerId);

		await createApiKey(db, userId, { name: "new", permissions: {} });

		const keys = await db.select({ name: apiKeys.name }).from(apiKeys);
		expect(keys).toEqual([{ name: "new" }]);
	});

	it("removes the administrator role", async () => {
		const userId = await seedUser(db, {
			administratorRole: "users",
			username: "bob",
		});

		await convertUserToServiceAccount(db, userId, issuerId);

		expect((await readUser(userId)).administratorRole).toBeNull();
	});

	it("refuses an administrator target for an issuer without the full role", async () => {
		const limitedId = await seedUser(db, {
			administratorRole: "users",
			username: "limited",
		});
		const userId = await seedUser(db, {
			administratorRole: "base",
			username: "bob",
		});

		await expect(
			convertUserToServiceAccount(db, userId, limitedId),
		).rejects.toBeInstanceOf(ServiceAccountConversionForbiddenError);
		expect((await readUser(userId)).kind).toBe("human");
	});

	it("refuses the issuer's own account", async () => {
		await seedUser(db, { administratorRole: "full", username: "second" });

		await expect(
			convertUserToServiceAccount(db, issuerId, issuerId),
		).rejects.toBeInstanceOf(ServiceAccountConversionForbiddenError);
	});

	it("refuses the last full administrator", async () => {
		const otherId = await seedUser(db, { username: "bob" });

		await expect(
			convertUserToServiceAccount(db, issuerId, otherId),
		).rejects.toBeInstanceOf(LastFullAdministratorError);
	});

	it("refuses a pending account", async () => {
		const userId = await seedUser(db, { lifecycleState: "pending" });

		await expect(
			convertUserToServiceAccount(db, userId, issuerId),
		).rejects.toBeInstanceOf(PendingAccountError);
	});

	it("refuses a username that API key authentication refuses", async () => {
		const userId = await seedUser(db, { username: "jobs_bot" });

		await expect(
			convertUserToServiceAccount(db, userId, issuerId),
		).rejects.toBeInstanceOf(ServiceUsernameError);
	});

	it("refuses an account that is already a service", async () => {
		const userId = await seedUser(db, { kind: "service", username: "robot" });

		await expect(
			convertUserToServiceAccount(db, userId, issuerId),
		).rejects.toBeInstanceOf(UserNotFoundError);
	});
});
