import { seedUser } from "@virtool/data/auth/test/fixtures";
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
import { ownerlessRows } from "./bodies/ownerless-rows";
import { executeDataMigration } from "./run";

let database: TestDatabase;
let db: Db;

beforeAll(async () => {
	database = await createTestDatabase();
	db = database.db;
	await database.client`
		ALTER TABLE public.legacy_samples ALTER COLUMN user_id DROP NOT NULL
	`;
	await database.client`
		ALTER TABLE public.subtractions ALTER COLUMN user_id DROP NOT NULL
	`;
	await database.client`
		ALTER TABLE public.banners ALTER COLUMN user_id DROP NOT NULL
	`;
}, 60_000);

afterAll(async () => {
	await database.drop();
});

beforeEach(async () => {
	await database.client`
		TRUNCATE public.legacy_samples, public.subtractions, public.banners CASCADE
	`;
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
		ownerlessRows,
	);
}

/** Seed one sample, subtraction, and banner with this owner. */
async function seedRows(name: string, userId: number | null) {
	await database.client`
		INSERT INTO public.legacy_samples
			(name, host, isolate, locale, notes, library_type, format, created_at,
			paired, ready, hold, is_legacy, all_read, all_write, group_read,
			group_write, user_id)
		VALUES (${name}, '', '', '', '', 'normal', 'fastq', now(),
			false, true, true, true, true, false, false, false, ${userId})
	`;
	await database.client`
		INSERT INTO public.subtractions
			(name, nickname, created_at, deleted, ready, user_id)
		VALUES (${name}, '', now(), false, true, ${userId})
	`;
	await database.client`
		INSERT INTO public.banners (active, color, message, user_id)
		VALUES (false, 'red', ${name}, ${userId})
	`;
}

function listOwners() {
	return database.client<{ name: string; source: string; userId: number }[]>`
		SELECT 'banner' AS source, message AS name, user_id AS "userId"
		FROM public.banners
		UNION ALL
		SELECT 'sample', name, user_id FROM public.legacy_samples
		UNION ALL
		SELECT 'subtraction', name, user_id FROM public.subtractions
		ORDER BY source, name
	`;
}

it("attributes only ownerless rows to the unknown principal", async () => {
	const ada = await seedUser(db, { username: "ada" });
	const unknown = await seedUser(db, { username: "unknown", kind: "unknown" });
	await seedRows("lost", null);
	await seedRows("owned", ada);

	const finished = await runAudit();

	expect(finished.error).toBeNull();
	expect(finished).toMatchObject({
		status: "passed",
		summary: { samples: 1, subtractions: 1, banners: 1 },
	});
	expect([...(await listOwners())]).toEqual([
		{ source: "banner", name: "lost", userId: unknown },
		{ source: "banner", name: "owned", userId: ada },
		{ source: "sample", name: "lost", userId: unknown },
		{ source: "sample", name: "owned", userId: ada },
		{ source: "subtraction", name: "lost", userId: unknown },
		{ source: "subtraction", name: "owned", userId: ada },
	]);
});

it("errors when the unknown principal is missing", async () => {
	await seedUser(db, { username: "unknown" });
	await seedRows("lost", null);

	expect(await runAudit()).toMatchObject({
		status: "errored",
		error: "the unknown principal is missing",
	});
});
