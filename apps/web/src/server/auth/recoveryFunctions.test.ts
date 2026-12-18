import { seedSession, seedUser } from "@virtool/data/auth/test/fixtures";
import { keyring } from "@virtool/data/crypto/test/fixtures";
import type { Db } from "@virtool/data/db/pg";
import { emailOutbox } from "@virtool/data/db/schema/emailOutbox";
import { settings } from "@virtool/data/db/schema/settings";
import { users } from "@virtool/data/db/schema/users";
import {
	createTestDatabase,
	type TestDatabase,
} from "@virtool/data/db/test/fixtures";
import { seedSettings } from "@virtool/data/settings/test/fixtures";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { callServerFn, type SplitServerFnModule } from "../test/serverFn";

let cookie = "";
vi.mock("@tanstack/react-start/server", () => ({
	getRequest: () =>
		new Request("https://virtool.test/_serverFn/test", {
			headers: { origin: "https://virtool.test", cookie },
		}),
	getCookie: vi.fn(),
	setCookie: vi.fn(),
	deleteCookie: vi.fn(),
}));
let db: Db;
vi.mock("../composition", () => ({
	get db() {
		return db;
	},
	get keyring() {
		return keyring;
	},
}));
const { sessionCookie } = await import("./test/fixtures");
const handlers = (await import(
	"./recoveryFunctions.ts?tss-serverfn-split"
)) as SplitServerFnModule;
let database: TestDatabase;

beforeAll(async () => {
	database = await createTestDatabase();
	db = database.db;
}, 60_000);
afterAll(async () => {
	await database.drop();
});
beforeEach(async () => {
	await db.delete(emailOutbox);
	await db.delete(settings);
	await db.delete(users);
	const administratorId = await seedUser(db, {
		administratorRole: "full",
		username: "admin",
	});
	cookie = sessionCookie(await seedSession(db, administratorId));
});

async function seedVerifiedUser(): Promise<number> {
	const userId = await seedUser(db, { email: "bob@virtool.test" });
	await db
		.update(users)
		.set({ emailVerified: true })
		.where(eq(users.id, userId));
	return userId;
}

it("doesn't return a link it emailed", async () => {
	const encrypted = keyring.encrypt("resend_api_key", "re_secret");
	if (!encrypted.ok) {
		throw new Error("expected a ready keyring");
	}
	await seedSettings(db, {
		emailApiKey: encrypted.value,
		emailEnabled: true,
		emailSenderAddress: "noreply@virtool.test",
	});
	const userId = await seedVerifiedUser();

	const result = await callServerFn(handlers, "issueAdministratorRecoveryFn", {
		userId,
	});

	expect(result).toEqual({ delivery: "queued", expiresAt: expect.any(Date) });
	expect(await db.select().from(emailOutbox)).toHaveLength(1);
});

it("returns a link it couldn't email", async () => {
	const userId = await seedVerifiedUser();

	const result = await callServerFn(handlers, "issueAdministratorRecoveryFn", {
		userId,
	});

	expect(result).toEqual({
		delivery: "copy_only",
		expiresAt: expect.any(Date),
		url: expect.stringMatching(
			/\/recover#token=.+&purpose=administrator_recovery$/,
		),
	});
	expect(await db.select().from(emailOutbox)).toHaveLength(0);
});

it.each(["issueAdministratorRecoveryFn", "revokeAdministratorRecoveryFn"])(
	"%s refuses an administrator target without the full role",
	async (name) => {
		const callerId = await seedUser(db, {
			administratorRole: "users",
			username: "carol",
		});
		cookie = sessionCookie(await seedSession(db, callerId));
		const userId = await seedUser(db, { administratorRole: "base" });

		await expect(callServerFn(handlers, name, { userId })).rejects.toThrow(
			"Forbidden",
		);
	},
);
