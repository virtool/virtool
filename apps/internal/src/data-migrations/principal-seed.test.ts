import {
	seedApiKey,
	seedSession,
	seedSetupSession,
	seedSetupToken,
	seedUser,
} from "@virtool/data/auth/test/fixtures";
import type { Db } from "@virtool/data/db/pg";
import { dataMigrations } from "@virtool/data/db/schema/dataMigrations";
import { users } from "@virtool/data/db/schema/users";
import {
	createTestDatabase,
	type TestDatabase,
} from "@virtool/data/db/test/fixtures";
import { getSeededPrincipalIds } from "@virtool/data/users/principals";
import { createLogger } from "@virtool/logger";
import { MemoryStorage } from "@virtool/storage";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { principalSeed } from "./bodies/principal-seed";
import { executeDataMigration } from "./run";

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
	await db.delete(dataMigrations);
	await db.delete(users);
});

function runAudit() {
	return executeDataMigration(
		{
			db,
			client: database.client,
			logger: createLogger({ name: "test", level: "silent" }),
			signal: new AbortController().signal,
			storage: new MemoryStorage(),
		},
		principalSeed,
	);
}

/** Seed a row from an earlier release that holds a password. */
function seedLegacyRow(username: string): Promise<number> {
	return seedUser(db, { username });
}

async function listRows() {
	return database.client<
		{
			id: number;
			username: string;
			kind: string;
			lastPasswordChange: Date | null;
		}[]
	>`
		SELECT id, username, kind, last_password_change AS "lastPasswordChange"
		FROM public.users ORDER BY username
	`;
}

it("inserts both principals into a database that has neither", async () => {
	const ada = await seedUser(db, { username: "ada" });

	const finished = await runAudit();

	expect(finished.error).toBeNull();
	expect(finished).toMatchObject({
		status: "passed",
		summary: { converted: 0, inserted: 2 },
	});
	expect(await listRows()).toMatchObject([
		{ id: ada, username: "ada", kind: "human" },
		{ username: "unknown", kind: "unknown", lastPasswordChange: null },
		{ username: "virtool", kind: "system", lastPasswordChange: null },
	]);
	expect(await getSeededPrincipalIds(db)).toBeTruthy();
});

it("converts existing rows that hold the seeded usernames and keeps their ids", async () => {
	const unknown = await seedLegacyRow("unknown");
	const virtool = await seedLegacyRow("virtool");

	const finished = await runAudit();

	expect(finished).toMatchObject({
		status: "passed",
		summary: { converted: 2, inserted: 0 },
	});
	expect(await listRows()).toEqual([
		{
			id: unknown,
			username: "unknown",
			kind: "unknown",
			lastPasswordChange: null,
		},
		{
			id: virtool,
			username: "virtool",
			kind: "system",
			lastPasswordChange: null,
		},
	]);
	expect(await getSeededPrincipalIds(db)).toEqual({ unknown, virtool });
});

it("converts one existing row and inserts the other", async () => {
	const unknown = await seedLegacyRow("unknown");

	const finished = await runAudit();

	expect(finished).toMatchObject({
		status: "passed",
		summary: { converted: 1, inserted: 1 },
	});
	expect((await getSeededPrincipalIds(db)).unknown).toBe(unknown);
});

it("converts a row that someone can sign in as and removes its access", async () => {
	const unknown = await seedUser(db, {
		username: "unknown",
		administratorRole: "full",
		authMigratedAt: new Date(),
	});
	await database.client`
		INSERT INTO public.auth_accounts
			(account_id, provider_id, user_id, password, created_at, updated_at)
		VALUES (${String(unknown)}, 'credential', ${unknown}, 'hash', now(), now())
	`;
	await database.client`
		UPDATE public.users SET two_factor_enabled = true WHERE id = ${unknown}
	`;
	await seedSession(db, unknown);
	await seedApiKey(db, unknown);
	await seedSetupToken(db, unknown, "password_recovery");
	await seedSetupSession(db, unknown, "email_remediation");

	const finished = await runAudit();

	expect(finished).toMatchObject({
		status: "passed",
		summary: { converted: 1, inserted: 1 },
	});
	expect(
		await database.client`
			SELECT kind, password, administrator_role AS "administratorRole",
				two_factor_enabled AS "twoFactorEnabled"
			FROM public.users WHERE id = ${unknown}
		`,
	).toEqual([
		{
			kind: "unknown",
			password: null,
			administratorRole: null,
			twoFactorEnabled: null,
		},
	]);

	const [counts] = await database.client`
		SELECT
			(SELECT count(*)::int FROM public.auth_accounts WHERE user_id = ${unknown}) AS accounts,
			(SELECT count(*)::int FROM public.auth_sessions WHERE user_id = ${unknown}) AS sessions,
			(SELECT count(*)::int FROM public.api_keys WHERE user_id = ${unknown}) AS "apiKeys",
			(SELECT count(*)::int FROM public.setup_tokens WHERE user_id = ${unknown}) AS "setupTokens",
			(SELECT count(*)::int FROM public.setup_sessions WHERE user_id = ${unknown}) AS "setupSessions"
	`;
	expect(counts).toEqual({
		accounts: 0,
		sessions: 0,
		apiKeys: 0,
		setupTokens: 0,
		setupSessions: 0,
	});
});
