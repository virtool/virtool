import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";

import { hashPassword, verifyPassword } from "../auth/password";
import { issueSetupTokenInTransaction } from "../auth/setup";
import { seedSession, seedUser } from "../auth/test/fixtures";
import { createKeyring } from "../crypto/keyring";
import type { Db, PgClient } from "../db/pg";
import { authSessions } from "../db/schema/auth";
import { groups, userGroups } from "../db/schema/groups";
import { settings } from "../db/schema/settings";
import { users } from "../db/schema/users";
import { createTestDatabase, type TestDatabase } from "../db/test/fixtures";
import { createEmitter } from "../events/emit";
import { addToGroup, seedGroup } from "../groups/test/fixtures";
import { seedSettings } from "../settings/test/fixtures";
import { testLogger } from "../test/logger";
import { LastFullAdministratorError } from "./administrators";
import {
	changePassword,
	createFirstAdministrator,
	createUser,
	FirstAdministratorExistsError,
	findAdministeredUsers,
	findUsers,
	GroupMembershipError,
	getAccount,
	getAccountSecurity,
	getAdministratorRole,
	getGravatarEmail,
	getUser,
	getUserCount,
	getUsername,
	InvalidPasswordError,
	listAdministratorRoles,
	listUsers,
	markChangelogSeen,
	PendingAccountError,
	setAdministratorRole,
	UserConflictError,
	UserNotFoundError,
	updateAccountSettings,
	updateUser,
} from "./data";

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
	await db.delete(users);
	await db.delete(groups);
});

// The `users.settings` JSONB column as it is stored against every account that
// exists today: snake_case, where the model this side returns is not. Seeding
// the camelCase spelling here would let a read that never maps anything pass.
const storedSettings = {
	quick_analyze_workflow: "nuvs",
	show_ids: false,
	show_versions: true,
	skip_quick_analyze_dialog: false,
};

describe("getAccountSecurity", () => {
	beforeEach(async () => {
		await db.delete(settings);
	});

	async function issueVerification(
		userId: number,
		candidateEmail: string,
		lifetimeMs?: number,
	) {
		await db.transaction((tx) =>
			issueSetupTokenInTransaction(tx, {
				userId,
				purpose: "email_verification",
				candidateEmail,
				sourceEmail: "alice@example.com",
				lifetimeMs,
			}),
		);
	}

	it("reports an account with no pending change and no TOTP", async () => {
		await seedSettings(db, { mfaPolicy: "optional" });
		const userId = await seedUser(db, { email: "alice@example.com" });
		await db
			.update(users)
			.set({ emailVerified: true })
			.where(eq(users.id, userId));

		expect(await getAccountSecurity(db, userId)).toEqual({
			emailVerified: true,
			mfaRequired: false,
			pendingEmail: null,
			twoFactorEnabled: false,
		});
	});

	it("reports the address waiting for verification", async () => {
		const userId = await seedUser(db, { email: "alice@example.com" });
		await issueVerification(userId, "new@example.com");

		expect(await getAccountSecurity(db, userId)).toMatchObject({
			pendingEmail: "new@example.com",
		});
	});

	it("does not report a verification of the current address as pending", async () => {
		const userId = await seedUser(db, { email: "Alice@Example.com" });
		await issueVerification(userId, "alice@example.com");

		expect(await getAccountSecurity(db, userId)).toMatchObject({
			pendingEmail: null,
		});
	});

	it("does not report an expired verification as pending", async () => {
		const userId = await seedUser(db, { email: "alice@example.com" });
		await issueVerification(userId, "new@example.com", -1000);

		expect(await getAccountSecurity(db, userId)).toMatchObject({
			pendingEmail: null,
		});
	});

	it("reports TOTP and the required policy", async () => {
		await seedSettings(db, { mfaPolicy: "required" });
		const userId = await seedUser(db);
		await db
			.update(users)
			.set({ twoFactorEnabled: true })
			.where(eq(users.id, userId));

		expect(await getAccountSecurity(db, userId)).toMatchObject({
			mfaRequired: true,
			twoFactorEnabled: true,
		});
	});

	it("throws for an unknown user", async () => {
		await expect(getAccountSecurity(db, 999_999)).rejects.toThrow(
			UserNotFoundError,
		);
	});
});

describe("getAccount", () => {
	it("returns the email and settings that only the account holder may read", async () => {
		const userId = await seedUser(db, {
			email: "alice@example.com",
			username: "alice",
			settings: storedSettings,
		});

		const account = await getAccount(db, userId);

		expect(account.email).toBe("alice@example.com");
		expect(account.settings).toEqual({
			avatarSource: "initials",
			pathoscopeColumns: ["name", "weight", "depth", "coverage"],
			preferAcronym: false,
			quickAnalyzeWorkflow: "nuvs",
			referenceExportFastaHeader: "full",
			referenceExportTableFormat: "csv",
			showIds: false,
			showVersions: true,
			skipQuickAnalyzeDialog: false,
			timeFormat: "relative",
		});
	});

	// A blob written by an older release can be missing a key this side now
	// expects. Falling back per field keeps a partial blob readable instead
	// of handing the client `undefined` for a boolean it renders a toggle from.
	it("falls back to the defaults for keys the stored blob is missing", async () => {
		const userId = await seedUser(db, {
			username: "bob",
			settings: { show_ids: false },
		});

		const account = await getAccount(db, userId);

		expect(account.settings).toEqual({
			avatarSource: "initials",
			pathoscopeColumns: ["name", "weight", "depth", "coverage"],
			preferAcronym: false,
			quickAnalyzeWorkflow: "pathoscope",
			referenceExportFastaHeader: "full",
			referenceExportTableFormat: "csv",
			showIds: false,
			showVersions: true,
			skipQuickAnalyzeDialog: true,
			timeFormat: "relative",
		});
	});

	it("returns the same user fields the administration views see", async () => {
		const userId = await seedUser(db, {
			administratorRole: "full",
			username: "alice",
		});

		const account = await getAccount(db, userId);

		expect(account).toMatchObject({
			id: userId,
			lifecycleState: "normal",
			username: "alice",
			administratorRole: "full",
			active: true,
			groups: [],
			primaryGroup: null,
		});
	});

	// The route guards on /login and /_authenticated read a rejection as "nobody
	// is signed in", so this must throw rather than resolve undefined.
	it("throws when the user does not exist", async () => {
		await expect(getAccount(db, 404)).rejects.toBeInstanceOf(UserNotFoundError);
	});
});

describe("markChangelogSeen", () => {
	const earlier = new Date("2020-01-01T00:00:00.000Z");
	const later = new Date("2020-02-01T00:00:00.000Z");

	async function setWatermark(userId: number, date: Date) {
		await db
			.update(users)
			.set({ lastSeenChangelogAt: date })
			.where(eq(users.id, userId));
	}

	it("starts a new user's watermark at the given date", async () => {
		const { id } = await createUser(db, {
			username: "alice",
			password: "a-real-password",
			lastSeenChangelogAt: earlier,
		});

		const { lastSeenChangelogAt } = await getAccount(db, id);

		expect(lastSeenChangelogAt).toEqual(earlier);
	});

	it("moves the watermark forward to the entry date", async () => {
		const userId = await seedUser(db);
		await setWatermark(userId, earlier);

		await markChangelogSeen(db, userId, later);

		const account = await getAccount(db, userId);
		expect(account.lastSeenChangelogAt).toEqual(later);
	});

	it("leaves the watermark unchanged for an older entry date", async () => {
		const userId = await seedUser(db);
		await setWatermark(userId, later);

		await markChangelogSeen(db, userId, earlier);

		const account = await getAccount(db, userId);
		expect(account.lastSeenChangelogAt).toEqual(later);
	});

	it("leaves other users unchanged", async () => {
		const userId = await seedUser(db, { username: "alice" });
		const otherId = await seedUser(db, { username: "bob" });
		await Promise.all([
			setWatermark(userId, earlier),
			setWatermark(otherId, earlier),
		]);

		await markChangelogSeen(db, userId, later);

		const other = await getAccount(db, otherId);
		expect(other.lastSeenChangelogAt).toEqual(earlier);
	});
});

describe("getUsername", () => {
	it("returns the user's username", async () => {
		const userId = await seedUser(db, { username: "alice" });

		expect(await getUsername(db, userId)).toBe("alice");
	});

	it("returns null for a pending user", async () => {
		const userId = await seedUser(db, { lifecycleState: "pending" });

		expect(await getUsername(db, userId)).toBeNull();
	});

	it("returns null when the user does not exist", async () => {
		expect(await getUsername(db, 999)).toBeNull();
	});
});

describe("getGravatarEmail", () => {
	async function seedGravatarUser({
		active = true,
		avatarSource = "gravatar",
		email = " Alice@Example.com ",
	} = {}) {
		await seedUser(db, {
			active,
			email,
			username: "alice",
			settings: { avatar_source: avatarSource },
		});
	}

	it("returns the normalized email when the user chose Gravatar", async () => {
		await seedGravatarUser();

		expect(await getGravatarEmail(db, "alice")).toBe("alice@example.com");
	});

	it("matches the username in any case", async () => {
		await seedGravatarUser();

		expect(await getGravatarEmail(db, " Alice ")).toBe("alice@example.com");
	});

	it.each([
		["the user did not choose Gravatar", { avatarSource: "initials" }],
		["the email is empty", { email: "" }],
		["the user is deactivated", { active: false }],
	])("returns null when %s", async (_, options) => {
		await seedGravatarUser(options);

		expect(await getGravatarEmail(db, "alice")).toBeNull();
	});

	it("returns null when no user has the username", async () => {
		expect(await getGravatarEmail(db, "nobody")).toBeNull();
	});
});

describe("updateAccountSettings", () => {
	it("writes the changed key in its stored spelling and keeps the others", async () => {
		const userId = await seedUser(db, {
			username: "alice",
			settings: storedSettings,
		});

		const settings = await updateAccountSettings(db, userId, {
			preferAcronym: true,
		});

		expect(settings).toEqual({
			avatarSource: "initials",
			pathoscopeColumns: ["name", "weight", "depth", "coverage"],
			preferAcronym: true,
			quickAnalyzeWorkflow: "nuvs",
			referenceExportFastaHeader: "full",
			referenceExportTableFormat: "csv",
			showIds: false,
			showVersions: true,
			skipQuickAnalyzeDialog: false,
			timeFormat: "relative",
		});

		const [row] = await db.select().from(users).where(eq(users.id, userId));
		expect(row?.settings).toEqual({
			...storedSettings,
			prefer_abbreviation: true,
		});
	});

	it("reads back the reference export defaults it writes", async () => {
		const userId = await seedUser(db, { username: "carol" });

		await updateAccountSettings(db, userId, {
			referenceExportFastaHeader: "accession",
			referenceExportTableFormat: "tsv",
		});

		expect((await getAccount(db, userId)).settings).toMatchObject({
			referenceExportFastaHeader: "accession",
			referenceExportTableFormat: "tsv",
		});
	});

	it("reads back the time format it writes", async () => {
		const userId = await seedUser(db, { username: "dave" });

		await updateAccountSettings(db, userId, { timeFormat: "absolute" });

		expect((await getAccount(db, userId)).settings.timeFormat).toBe("absolute");

		const [row] = await db.select().from(users).where(eq(users.id, userId));
		expect(row?.settings).toMatchObject({ time_format: "absolute" });
	});

	it("falls back to relative times for an unknown stored time format", async () => {
		const userId = await seedUser(db, {
			username: "erin",
			settings: { time_format: "sundial" },
		});

		expect((await getAccount(db, userId)).settings.timeFormat).toBe("relative");
	});

	it("reads back the Pathoscope columns it writes", async () => {
		const userId = await seedUser(db, { username: "bob" });

		const settings = await updateAccountSettings(db, userId, {
			pathoscopeColumns: ["weight", "depth"],
		});

		expect(settings.pathoscopeColumns).toEqual(["weight", "depth"]);
		expect((await getAccount(db, userId)).settings.pathoscopeColumns).toEqual([
			"weight",
			"depth",
		]);
	});

	it("throws when the user does not exist", async () => {
		await expect(
			updateAccountSettings(db, 404, { preferAcronym: true }),
		).rejects.toBeInstanceOf(UserNotFoundError);
	});

	describe("publishing", () => {
		let notify: ReturnType<typeof vi.fn>;

		beforeEach(() => {
			// The fixture's emitter really NOTIFYs, so a published frame would be
			// invisible.
			notify = vi.fn().mockResolvedValue(undefined);
			createEmitter({
				client: { notify } as unknown as PgClient,
				logger: testLogger,
			});
		});

		afterEach(() => {
			createEmitter({ client: database.client, logger: testLogger });
		});

		it("publishes an account update for the user", async () => {
			const userId = await seedUser(db, { username: "dave" });

			await updateAccountSettings(db, userId, { showIds: true });

			expect(notify).toHaveBeenCalledWith(
				"client_events",
				JSON.stringify({
					domain: "account",
					resource_id: userId,
					operation: "update",
				}),
			);
		});

		it("publishes nothing when the user does not exist", async () => {
			await expect(
				updateAccountSettings(db, 404, { showIds: true }),
			).rejects.toBeInstanceOf(UserNotFoundError);

			expect(notify).not.toHaveBeenCalled();
		});
	});
});

async function countSessions(userId: number): Promise<number> {
	const rows = await db
		.select({ sessionId: authSessions.id })
		.from(authSessions)
		.where(eq(authSessions.userId, userId));
	return rows.length;
}

async function readUser(userId: number) {
	const [row] = await db.select().from(users).where(eq(users.id, userId));
	return row;
}

describe("updateUser", () => {
	it("deletes the user's sessions when they are deactivated", async () => {
		const userId = await seedUser(db);
		await seedSession(db, userId);
		await seedSession(db, userId);

		await updateUser(db, userId, { active: false });

		expect(await countSessions(userId)).toBe(0);
		expect((await readUser(userId))?.active).toBe(false);
	});

	it("leaves sessions alone when only the username changes", async () => {
		const userId = await seedUser(db);
		await seedSession(db, userId);

		await updateUser(db, userId, { username: "renamed" });

		expect(await countSessions(userId)).toBe(1);
		expect((await readUser(userId))?.username).toBe("renamed");
	});

	it("stores a changed username normalized", async () => {
		const userId = await seedUser(db, { username: "alice" });

		const updated = await updateUser(db, userId, { username: " Renamed " });

		expect(updated.username).toBe("renamed");
		expect((await readUser(userId))?.username).toBe("renamed");
	});

	it("leaves sessions alone when only group membership changes", async () => {
		const userId = await seedUser(db);
		await seedSession(db, userId);

		await updateUser(db, userId, { groups: [] });

		expect(await countSessions(userId)).toBe(1);
	});

	it("revokes only the target user's sessions", async () => {
		const alice = await seedUser(db, { username: "alice" });
		const bob = await seedUser(db, { username: "bob" });
		await seedSession(db, alice);
		await seedSession(db, bob);

		await updateUser(db, alice, { active: false });

		expect(await countSessions(alice)).toBe(0);
		expect(await countSessions(bob)).toBe(1);
	});

	it("rolls back the deactivation and the session deletion together on failure", async () => {
		const userId = await seedUser(db);
		await seedSession(db, userId);

		// Pairing the deactivation with a primaryGroup the user does not belong to
		// makes the promote fail inside the same transaction, so nothing commits.
		await expect(
			updateUser(db, userId, { active: false, primaryGroup: 999 }),
		).rejects.toBeInstanceOf(GroupMembershipError);

		expect(await countSessions(userId)).toBe(1);
		expect((await readUser(userId))?.active).toBe(true);
	});

	it("rejects an unknown group and keeps the existing membership", async () => {
		const userId = await seedUser(db);
		const groupId = await seedGroup(db);
		await updateUser(db, userId, { groups: [groupId] });

		await expect(
			updateUser(db, userId, { groups: [groupId, 999] }),
		).rejects.toBeInstanceOf(GroupMembershipError);

		const memberships = await db
			.select({ groupId: userGroups.groupId })
			.from(userGroups)
			.where(eq(userGroups.userId, userId));
		expect(memberships).toEqual([{ groupId }]);
	});

	it("replaces group membership, keeping the primary flag on a group that stays", async () => {
		const userId = await seedUser(db);
		const keep = await seedGroup(db, { name: "keep" });
		const drop = await seedGroup(db, { name: "drop" });
		const add = await seedGroup(db, { name: "add" });
		await updateUser(db, userId, { groups: [keep, drop], primaryGroup: keep });

		await updateUser(db, userId, { groups: [keep, add] });

		const memberships = await db
			.select()
			.from(userGroups)
			.where(eq(userGroups.userId, userId));
		expect(memberships.map((row) => row.groupId).sort()).toEqual(
			[keep, add].sort(),
		);
		// The primary survives because its group is still a member.
		const primary = memberships.find((row) => row.primary);
		expect(primary?.groupId).toBe(keep);
	});

	it("promotes a group the user belongs to and demotes the previous primary", async () => {
		const userId = await seedUser(db);
		const first = await seedGroup(db, { name: "first" });
		const second = await seedGroup(db, { name: "second" });
		await addToGroup(db, userId, first);
		await addToGroup(db, userId, second);

		await updateUser(db, userId, { primaryGroup: first });
		await updateUser(db, userId, { primaryGroup: second });

		const memberships = await db
			.select()
			.from(userGroups)
			.where(eq(userGroups.userId, userId));
		expect(
			memberships.filter((row) => row.primary).map((row) => row.groupId),
		).toEqual([second]);
	});

	it("rejects multiple primary groups for one user", async () => {
		const userId = await seedUser(db);
		const first = await seedGroup(db, { name: "first" });
		const second = await seedGroup(db, { name: "second" });
		await db
			.insert(userGroups)
			.values({ userId, groupId: first, primary: true });

		await expect(
			db.insert(userGroups).values({ userId, groupId: second, primary: true }),
		).rejects.toMatchObject({ cause: { code: "23505" } });
	});

	it("clears the primary group", async () => {
		const userId = await seedUser(db);
		const groupId = await seedGroup(db);
		await addToGroup(db, userId, groupId);
		await updateUser(db, userId, { primaryGroup: groupId });

		await updateUser(db, userId, { primaryGroup: null });

		const memberships = await db
			.select()
			.from(userGroups)
			.where(eq(userGroups.userId, userId));
		expect(memberships.every((row) => !row.primary)).toBe(true);
	});

	it("rejects a primary group the user does not belong to", async () => {
		const userId = await seedUser(db);
		const groupId = await seedGroup(db);

		await expect(
			updateUser(db, userId, { primaryGroup: groupId }),
		).rejects.toBeInstanceOf(GroupMembershipError);
	});

	it("throws when the user does not exist", async () => {
		await expect(
			updateUser(db, 404, { username: "ghost" }),
		).rejects.toBeInstanceOf(UserNotFoundError);
	});
});

describe("changePassword", () => {
	async function seedUserWithPassword(password: string): Promise<number> {
		return seedUser(db, { password: await hashPassword(password) });
	}

	it("replaces the password", async () => {
		const userId = await seedUserWithPassword("old_password_123");
		const before = await readUser(userId);

		const account = await changePassword(db, {
			userId,
			oldPassword: "old_password_123",
			password: "new_password_123",
		});

		const after = await readUser(userId);
		expect(
			await verifyPassword("new_password_123", after?.password as Buffer),
		).toBe(true);
		expect(after?.lastPasswordChange?.getTime()).toBeGreaterThanOrEqual(
			before?.lastPasswordChange?.getTime() ?? 0,
		);
		expect(account.id).toBe(userId);
	});

	it("revokes every existing Better Auth session", async () => {
		const userId = await seedUserWithPassword("old_password_123");
		await seedSession(db, userId);
		await seedSession(db, userId);

		await changePassword(db, {
			userId,
			oldPassword: "old_password_123",
			password: "new_password_123",
		});

		const rows = await db
			.select()
			.from(authSessions)
			.where(eq(authSessions.userId, userId));

		expect(rows).toHaveLength(0);
	});

	it("rejects a wrong old password and leaves everything alone", async () => {
		const userId = await seedUserWithPassword("old_password_123");
		await seedSession(db, userId);

		await expect(
			changePassword(db, {
				userId,
				oldPassword: "wrong_password_123",
				password: "new_password_123",
			}),
		).rejects.toBeInstanceOf(InvalidPasswordError);

		expect(await countSessions(userId)).toBe(1);
		expect(
			await verifyPassword(
				"old_password_123",
				(await readUser(userId))?.password as Buffer,
			),
		).toBe(true);
	});

	it("throws when the user does not exist", async () => {
		await expect(
			changePassword(db, {
				userId: 404,
				oldPassword: "old_password_123",
				password: "new_password_123",
			}),
		).rejects.toBeInstanceOf(UserNotFoundError);
	});

	it("refuses when another password change wins the race", async () => {
		const userId = await seedUserWithPassword("old_password_123");
		await seedSession(db, userId);
		const replacementHash = await hashPassword("replacement_password_123");

		const pending = changePassword(db, {
			userId,
			oldPassword: "old_password_123",
			password: "new_password_123",
		});

		await db
			.update(users)
			.set({ password: replacementHash })
			.where(eq(users.id, userId));

		await expect(pending).rejects.toBeInstanceOf(InvalidPasswordError);

		// The other credential and the rolled-back session revocation survive.
		const after = await readUser(userId);
		expect(
			await verifyPassword(
				"replacement_password_123",
				after?.password as Buffer,
			),
		).toBe(true);
		expect(await countSessions(userId)).toBe(1);
	});
});

describe("getUserCount", () => {
	it("counts human users and ignores principals", async () => {
		await seedUser(db, { username: "unknown", kind: "unknown" });
		await seedUser(db, { username: "virtool", kind: "system" });
		expect(await getUserCount(db)).toBe(0);
		await seedUser(db, { username: "alice" });
		await seedUser(db, { username: "bob" });
		expect(await getUserCount(db)).toBe(2);
	});
});

describe("createFirstAdministrator", () => {
	const input = {
		username: "ada",
		email: "ada@example.com",
		password: "a long enough password",
		deliveryAvailable: false,
		getVerificationUrl: (token: string) => `https://virtool.test/${token}`,
		keyring: createKeyring(randomBytes(32).toString("base64"), undefined),
		lastSeenChangelogAt: new Date("2026-01-01T00:00:00Z"),
	};

	it("creates the administrator when only principals exist", async () => {
		await seedUser(db, { username: "unknown", kind: "unknown" });
		await seedUser(db, { username: "virtool", kind: "system" });

		const { user } = await createFirstAdministrator(db, input);

		expect(user.username).toBe("ada");
		expect(user.administratorRole).toBe("full");
	});

	it("refuses once a human user exists", async () => {
		await seedUser(db, { username: "alice" });

		await expect(createFirstAdministrator(db, input)).rejects.toBeInstanceOf(
			FirstAdministratorExistsError,
		);
	});
});

describe("listUsers", () => {
	it("returns only active users, username-ascending", async () => {
		await seedUser(db, { username: "charlie" });
		await seedUser(db, { username: "alice" });
		await seedUser(db, { username: "bob", active: false });
		await seedUser(db, { kind: "service", username: "dave" });

		const result = await listUsers(db);

		expect(result).toEqual([
			{ id: expect.any(Number), username: "alice", kind: "human" },
			{ id: expect.any(Number), username: "charlie", kind: "human" },
			{ id: expect.any(Number), username: "dave", kind: "service" },
		]);
	});

	it("leaves out a pending account", async () => {
		await seedUser(db, { username: "alice" });
		await seedUser(db, { username: "bob", lifecycleState: "pending" });

		expect((await listUsers(db)).map((user) => user.username)).toEqual([
			"alice",
		]);
	});
});

describe("findUsers", () => {
	it("never returns pending accounts", async () => {
		const alice = await seedUser(db, { username: "alice" });
		await seedUser(db, { lifecycleState: "pending" });

		const result = await findUsers(db, {});

		expect(result.items.map((user) => user.id)).toEqual([alice]);
		expect(result.foundCount).toBe(1);
	});

	// Pending rows are left out by the query, so they never count toward a page.
	it("fills each page with set-up users", async () => {
		await seedUser(db, { username: "a" });
		await seedUser(db, { lifecycleState: "pending" });
		await seedUser(db, { username: "b" });
		await seedUser(db, { lifecycleState: "pending" });
		await seedUser(db, { username: "c" });

		const page1 = await findUsers(db, { page: 1, perPage: 2 });
		const page2 = await findUsers(db, { page: 2, perPage: 2 });

		expect(page1.items.map((user) => user.username)).toEqual(["a", "b"]);
		expect(page2.items.map((user) => user.username)).toEqual(["c"]);
		expect(page1.pageCount).toBe(2);
	});

	// Any signed-in user may search, so the results must not show who has no
	// second factor.
	it("leaves out two-factor state", async () => {
		await seedUser(db, { username: "alice" });

		const [user] = (await findUsers(db, {})).items;

		expect(user).toBeDefined();
		expect(user).not.toHaveProperty("twoFactorEnabled");
	});

	it("filters by username substring", async () => {
		await seedUser(db, { username: "alice" });
		await seedUser(db, { username: "malice" });
		await seedUser(db, { username: "bob" });

		const result = await findUsers(db, { term: "lice" });

		expect(result.items.map((user) => user.username)).toEqual([
			"alice",
			"malice",
		]);
		expect(result.foundCount).toBe(2);
		expect(result.totalCount).toBe(3);
	});

	it("matches % and _ in the term literally", async () => {
		await seedUser(db, { username: "a_b" });
		await seedUser(db, { username: "axb" });
		await seedUser(db, { username: "c%d" });
		await seedUser(db, { username: "cxd" });

		const underscore = await findUsers(db, { term: "a_b" });
		const percent = await findUsers(db, { term: "c%d" });

		expect(underscore.items.map((user) => user.username)).toEqual(["a_b"]);
		expect(percent.items.map((user) => user.username)).toEqual(["c%d"]);
	});

	it("filters to administrators and to non-administrators", async () => {
		await seedUser(db, { username: "admin", administratorRole: "full" });
		await seedUser(db, { username: "regular" });

		const admins = await findUsers(db, { administrator: true });
		const regulars = await findUsers(db, { administrator: false });

		expect(admins.items.map((user) => user.username)).toEqual(["admin"]);
		expect(regulars.items.map((user) => user.username)).toEqual(["regular"]);
	});

	it("excludes inactive users by default and includes them on request", async () => {
		await seedUser(db, { username: "alice" });
		await seedUser(db, { username: "bob", active: false });

		const active = await findUsers(db, {});
		const inactive = await findUsers(db, { active: false });

		expect(active.items.map((user) => user.username)).toEqual(["alice"]);
		expect(inactive.items.map((user) => user.username)).toEqual(["bob"]);
	});

	it("fills each page and counts without excluded users", async () => {
		const a = await seedUser(db, { username: "a" });
		const b = await seedUser(db, { username: "b" });
		await seedUser(db, { username: "c" });
		await seedUser(db, { username: "d" });

		const result = await findUsers(db, { perPage: 2, excludeIds: [a, b] });

		expect(result.items.map((user) => user.username)).toEqual(["c", "d"]);
		expect(result.foundCount).toBe(2);
		expect(result.pageCount).toBe(1);
	});

	it("paginates and reports the page count", async () => {
		for (const username of ["a", "b", "c"]) {
			await seedUser(db, { username });
		}

		const page1 = await findUsers(db, { page: 1, perPage: 2 });
		const page2 = await findUsers(db, { page: 2, perPage: 2 });

		expect(page1.items.map((user) => user.username)).toEqual(["a", "b"]);
		expect(page2.items.map((user) => user.username)).toEqual(["c"]);
		expect(page1.pageCount).toBe(2);
	});
});

describe("findAdministeredUsers", () => {
	async function seedMixedUsers() {
		await seedUser(db, {
			username: "carol",
			email: "carol@example.com",
			administratorRole: "users",
		});
		await seedUser(db, {
			email: "invited@example.com",
			lifecycleState: "pending",
		});
		await seedUser(db, {
			username: "alice",
			email: "zed@example.com",
			administratorRole: "full",
		});
		await seedUser(db, { username: "bob", active: false });
	}

	async function getEmails(
		options: Parameters<typeof findAdministeredUsers>[1],
	) {
		return (await findAdministeredUsers(db, options)).items.map(
			(user) => user.email,
		);
	}

	it("returns every account with its email, pending accounts last", async () => {
		await seedMixedUsers();

		const result = await findAdministeredUsers(db, {});

		expect(result.items.map((user) => user.username)).toEqual([
			"alice",
			"bob",
			"carol",
			null,
		]);
		expect(result.items[3]?.lifecycleState).toBe("pending");
		expect(result.items[0]?.email).toBe("zed@example.com");
		expect(result.foundCount).toBe(4);
	});

	it("matches search wildcards literally", async () => {
		await seedUser(db, { username: "a_b", email: "one@example.com" });
		await seedUser(db, { username: "acb", email: "two@example.com" });

		expect(await getEmails({ term: "a_b" })).toEqual(["one@example.com"]);
		expect(await getEmails({ term: "%" })).toEqual([]);
	});

	it("filters by status", async () => {
		await seedMixedUsers();

		expect(await getEmails({ statuses: ["invited"] })).toEqual([
			"invited@example.com",
		]);
		expect(await getEmails({ statuses: ["deactivated"] })).toEqual([""]);
		expect(await getEmails({ statuses: ["active", "invited"] })).toEqual([
			"zed@example.com",
			"carol@example.com",
			"invited@example.com",
		]);
	});

	it("filters by role, where none means no administrator role", async () => {
		await seedMixedUsers();

		expect(await getEmails({ roles: ["full", "users"] })).toEqual([
			"zed@example.com",
			"carol@example.com",
		]);
		expect(await getEmails({ roles: ["none"] })).toEqual([
			"",
			"invited@example.com",
		]);
	});

	it("searches usernames and emails", async () => {
		await seedMixedUsers();

		expect(await getEmails({ term: "zed" })).toEqual(["zed@example.com"]);
		expect(await getEmails({ term: "car" })).toEqual(["carol@example.com"]);
	});

	it("sorts by email, role, and status in either direction", async () => {
		await seedMixedUsers();

		expect(await getEmails({ sort: "email", direction: "descending" })).toEqual(
			["zed@example.com", "invited@example.com", "carol@example.com", ""],
		);
		expect(await getEmails({ sort: "role" })).toEqual([
			"zed@example.com",
			"carol@example.com",
			"",
			"invited@example.com",
		]);
		expect(
			await getEmails({ sort: "status", direction: "descending" }),
		).toEqual([
			"",
			"invited@example.com",
			"zed@example.com",
			"carol@example.com",
		]);
	});
});

describe("getUser", () => {
	it("merges permissions across the user's groups and names the primary", async () => {
		const userId = await seedUser(db, { username: "alice" });
		const refs = await seedGroup(db, {
			name: "refs",
			permissions: { create_ref: true },
		});
		const samples = await seedGroup(db, {
			name: "samples",
			permissions: { create_sample: true },
		});
		await addToGroup(db, userId, refs);
		await addToGroup(db, userId, samples);
		await updateUser(db, userId, { primaryGroup: samples });

		const user = await getUser(db, userId);

		expect(user.permissions).toMatchObject({
			create_ref: true,
			create_sample: true,
			upload_file: false,
		});
		expect(user.groups.map((group) => group.name)).toEqual(["refs", "samples"]);
		expect(user.primaryGroup).toMatchObject({ id: samples, name: "samples" });
	});

	it("reports whether the user has confirmed a TOTP enrollment", async () => {
		const userId = await seedUser(db, { username: "alice" });
		expect((await getUser(db, userId)).twoFactorEnabled).toBe(false);

		await db
			.update(users)
			.set({ twoFactorEnabled: true })
			.where(eq(users.id, userId));

		expect((await getUser(db, userId)).twoFactorEnabled).toBe(true);
	});

	it("throws when the user does not exist", async () => {
		await expect(getUser(db, 404)).rejects.toBeInstanceOf(UserNotFoundError);
	});
});

describe("createUser", () => {
	it("creates a user with the default settings and no administrator role", async () => {
		const user = await createUser(db, {
			username: "alice",
			password: "a-real-password",
			lastSeenChangelogAt: new Date(),
		});

		expect(user).toMatchObject({
			lifecycleState: "normal",
			username: "alice",
			administratorRole: null,
			active: true,
			groups: [],
			primaryGroup: null,
		});

		// Asserted against the raw column, not the returned model: a user created
		// from this side has to be written in the same snake_case spelling every
		// stored blob already uses.
		const [row] = await db.select().from(users).where(eq(users.id, user.id));
		expect(row?.settings).toEqual({
			avatar_source: "initials",
			pathoscope_columns: ["name", "weight", "depth", "coverage"],
			prefer_abbreviation: false,
			skip_quick_analyze_dialog: true,
			show_ids: true,
			show_versions: true,
			quick_analyze_workflow: "pathoscope",
			reference_export_fasta_header: "full",
			reference_export_table_format: "csv",
			time_format: "relative",
		});
		// The password is hashed, not stored verbatim.
		expect(
			await verifyPassword("a-real-password", row?.password as Buffer),
		).toBe(true);
	});

	it("stores the username normalized", async () => {
		const user = await createUser(db, {
			username: " Alice ",
			lastSeenChangelogAt: new Date(),
			password: "a-real-password",
		});

		expect(user.username).toBe("alice");
		expect((await readUser(user.id))?.username).toBe("alice");
	});

	it("rejects a duplicate username in any case", async () => {
		await createUser(db, {
			username: "alice",
			password: "a-real-password",
			lastSeenChangelogAt: new Date(),
		});

		await expect(
			createUser(db, {
				username: "Alice",
				password: "another-password",
				lastSeenChangelogAt: new Date(),
			}),
		).rejects.toBeInstanceOf(UserConflictError);
	});
});

describe("setAdministratorRole", () => {
	it("assigns and clears the administrator role", async () => {
		await seedUser(db, { administratorRole: "full", username: "bob" });
		const userId = await seedUser(db);

		const promoted = await setAdministratorRole(db, userId, "full");
		expect(promoted.administratorRole).toBe("full");

		const demoted = await setAdministratorRole(db, userId, null);
		expect(demoted.administratorRole).toBeNull();
	});

	it("refuses to demote the last full administrator", async () => {
		const userId = await seedUser(db, { administratorRole: "full" });

		await expect(
			setAdministratorRole(db, userId, "users"),
		).rejects.toBeInstanceOf(LastFullAdministratorError);
		expect(await getAdministratorRole(db, userId)).toBe("full");
	});

	it("throws when the user does not exist", async () => {
		await expect(setAdministratorRole(db, 404, "full")).rejects.toBeInstanceOf(
			UserNotFoundError,
		);
	});
});

describe("getAdministratorRole", () => {
	it("returns the role, or null when there is none", async () => {
		const admin = await seedUser(db, {
			username: "admin",
			administratorRole: "settings",
		});
		const regular = await seedUser(db, { username: "regular" });

		expect(await getAdministratorRole(db, admin)).toBe("settings");
		expect(await getAdministratorRole(db, regular)).toBeNull();
	});
});

describe("listAdministratorRoles", () => {
	it("lists every assignable administrator role", async () => {
		const roles = listAdministratorRoles();

		expect(roles.map((role) => role.id)).toEqual([
			"full",
			"settings",
			"users",
			"base",
		]);
	});
});

describe("updateUser deactivation", () => {
	it("refuses to deactivate the last full administrator", async () => {
		const userId = await seedUser(db, { administratorRole: "full" });

		await expect(
			updateUser(db, userId, { active: false }),
		).rejects.toBeInstanceOf(LastFullAdministratorError);
		const [row] = await db
			.select({ active: users.active })
			.from(users)
			.where(eq(users.id, userId));
		expect(row?.active).toBe(true);
	});
});

describe("updateUser on a pending account", () => {
	it("refuses to change the username before setup", async () => {
		const userId = await seedUser(db, { lifecycleState: "pending" });

		await expect(
			updateUser(db, userId, { username: "new_username" }),
		).rejects.toBeInstanceOf(PendingAccountError);

		const [row] = await db.select().from(users).where(eq(users.id, userId));
		expect(row?.password).toBeNull();
		expect(row?.lifecycleState).toBe("pending");
	});

	it("reserves the username for the invitee while allowing group changes", async () => {
		const userId = await seedUser(db, { lifecycleState: "pending" });
		const group = await seedGroup(db, { name: "researchers" });

		await expect(
			updateUser(db, userId, { username: "ada" }),
		).rejects.toBeInstanceOf(PendingAccountError);
		const updated = await updateUser(db, userId, { groups: [group] });

		expect(updated.username).toBeNull();
		expect(updated.groups.map((entry) => entry.name)).toEqual(["researchers"]);
		expect(updated.lifecycleState).toBe("pending");
	});
});

describe("changePassword on a pending account", () => {
	it("reports a bad credential rather than a lifecycle state", async () => {
		const userId = await seedUser(db, { lifecycleState: "pending" });

		await expect(
			changePassword(db, {
				userId,
				oldPassword: "anything",
				password: "a-real-password",
			}),
		).rejects.toBeInstanceOf(InvalidPasswordError);
	});
});

describe("principal kinds", () => {
	async function seedPrincipals() {
		const alice = await seedUser(db, { username: "alice" });
		const service = await seedUser(db, {
			kind: "service",
			username: "uploader",
		});
		const system = await seedUser(db, { kind: "system", username: "virtool" });
		const unknown = await seedUser(db, {
			kind: "unknown",
			username: "unknown",
		});
		return { alice, service, system, unknown };
	}

	it("lists humans and services as owners", async () => {
		await seedPrincipals();

		expect((await listUsers(db)).map((user) => user.username)).toEqual([
			"alice",
			"uploader",
		]);
	});

	it("searches and counts only humans", async () => {
		await seedPrincipals();

		const result = await findUsers(db, {});

		expect(result.items.map((user) => user.username)).toEqual(["alice"]);
		expect(result.foundCount).toBe(1);
		expect(result.totalCount).toBe(1);
	});

	it("lists and counts only humans for administration", async () => {
		await seedPrincipals();

		const result = await findAdministeredUsers(db, {});

		expect(result.items.map((user) => user.username)).toEqual(["alice"]);
		expect(result.foundCount).toBe(1);
		expect(result.totalCount).toBe(1);
	});

	it.each(["service", "system", "unknown"] as const)(
		"refuses to read or edit a %s principal as a user",
		async (kind) => {
			const ids = await seedPrincipals();
			const userId = ids[kind];

			await expect(getUser(db, userId)).rejects.toBeInstanceOf(
				UserNotFoundError,
			);
			await expect(
				updateUser(db, userId, { active: false }),
			).rejects.toBeInstanceOf(UserNotFoundError);
			await expect(
				setAdministratorRole(db, userId, "full"),
			).rejects.toBeInstanceOf(UserNotFoundError);
			expect((await readUser(userId))?.administratorRole).toBeNull();
			expect((await readUser(userId))?.active).toBe(true);
		},
	);
});
