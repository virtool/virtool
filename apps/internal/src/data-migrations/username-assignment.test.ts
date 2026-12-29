import { seedUser } from "@virtool/data/auth/test/fixtures";
import { listDataMigrationFindings } from "@virtool/data/data-migrations/data";
import type { Db } from "@virtool/data/db/pg";
import { dataMigrations } from "@virtool/data/db/schema/dataMigrations";
import { users } from "@virtool/data/db/schema/users";
import {
	createTestDatabase,
	type TestDatabase,
} from "@virtool/data/db/test/fixtures";
import { createLogger } from "@virtool/logger";
import { MemoryStorage } from "@virtool/storage";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { usernameAssignment } from "./bodies/username-assignment";
import { executeDataMigration } from "./run";

let database: TestDatabase;
let db: Db;

beforeAll(async () => {
	database = await createTestDatabase();
	db = database.db;
	// The body runs before its paired migration adds this constraint.
	await database.client`
		ALTER TABLE public.users DROP CONSTRAINT username_matches_lifecycle_state
	`;
}, 60_000);

afterAll(async () => {
	await database.drop();
});

beforeEach(async () => {
	await db.delete(dataMigrations);
	await db.delete(users);
});

async function runAudit() {
	const finished = await executeDataMigration(
		{
			db,
			client: database.client,
			logger: createLogger({ name: "test", level: "silent" }),
			signal: new AbortController().signal,
			storage: new MemoryStorage(),
		},
		usernameAssignment,
	);

	expect(finished.error).toBeNull();

	return finished;
}

it("passes when exactly the set-up users have usernames", async () => {
	await seedUser(db, { username: "alice" });
	await seedUser(db, { lifecycleState: "pending" });

	expect(await runAudit()).toMatchObject({
		status: "passed",
		summary: { findings: 0 },
	});
});

it("reports each user whose username does not match the lifecycle state", async () => {
	const setUp = await seedUser(db, { username: "alice" });
	const pending = await seedUser(db, { lifecycleState: "pending" });
	await database.client`UPDATE public.users SET username = NULL WHERE id = ${setUp}`;
	await database.client`UPDATE public.users SET username = 'bob' WHERE id = ${pending}`;

	const finished = await runAudit();

	expect(finished).toMatchObject({
		status: "failed",
		summary: { findings: 2 },
	});
	expect(await listDataMigrationFindings(db, finished.id)).toMatchObject([
		{ code: "set_up_without_username", subject: `user:${setUp}` },
		{ code: "pending_has_username", subject: `user:${pending}` },
	]);
});
