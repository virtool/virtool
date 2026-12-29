import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { seedUser } from "@virtool/data/auth/test/fixtures";
import type { Db } from "@virtool/data/db/pg";
import { dataMigrations } from "@virtool/data/db/schema/dataMigrations";
import {
	createTestDatabase,
	type TestDatabase,
} from "@virtool/data/db/test/fixtures";
import { createLogger } from "@virtool/logger";
import { MemoryStorage } from "@virtool/storage";
import { afterEach, beforeEach, expect, it } from "vitest";
import { uploadState } from "./bodies/upload-state";
import { executeDataMigration } from "./run";

let database: TestDatabase;
let db: Db;
let userId: number;

beforeEach(async () => {
	database = await createTestDatabase();
	db = database.db;
	userId = await seedUser(db);
	// Return to the schema that servers from earlier releases write to.
	await database.client`
		ALTER TABLE public.uploads DROP COLUMN state, DROP COLUMN error
	`;
}, 60_000);

afterEach(async () => {
	await database.drop();
});

async function applyMigration(tag: string): Promise<void> {
	const path = fileURLToPath(
		new URL(`../../../../packages/data/drizzle/${tag}.sql`, import.meta.url),
	);
	await database.client.unsafe(await readFile(path, "utf8"));
}

function runBackfill() {
	return executeDataMigration(
		{
			db,
			client: database.client,
			logger: createLogger({ name: "test", level: "silent" }),
			signal: new AbortController().signal,
			storage: new MemoryStorage(),
		},
		uploadState,
	);
}

/** Insert an upload as a server from an earlier release does. */
async function insertLegacyUpload(ready: boolean): Promise<number> {
	const [row] = await database.client<{ id: number }[]>`
		INSERT INTO public.uploads (ready, type, user_id)
		VALUES (${ready}, 'reads', ${userId})
		RETURNING id
	`;

	if (!row) {
		throw new Error("upload not seeded");
	}

	return row.id;
}

async function finalizeLegacyUpload(id: number): Promise<void> {
	await database.client`UPDATE public.uploads SET ready = true WHERE id = ${id}`;
}

async function getState(id: number) {
	const [row] = await database.client<
		{ error: string | null; state: string | null }[]
	>`SELECT error, state FROM public.uploads WHERE id = ${id}`;

	return row;
}

it("sets the state of existing uploads from their ready flag", async () => {
	const finished = await insertLegacyUpload(true);
	const unfinished = await insertLegacyUpload(false);
	await applyMigration("0069_add_upload_state");

	expect(await runBackfill()).toMatchObject({
		error: null,
		status: "passed",
		summary: { backfilled: 2 },
	});
	expect(await getState(finished)).toEqual({ error: null, state: "ready" });
	expect(await getState(unfinished)).toEqual({
		error: null,
		state: "uploading",
	});

	await db.delete(dataMigrations);

	expect(await runBackfill()).toMatchObject({
		status: "passed",
		summary: { backfilled: 0 },
	});

	await applyMigration("0070_require_upload_state");
});

it("keeps the state correct for servers that write only the ready flag", async () => {
	const reserved = await insertLegacyUpload(false);
	await applyMigration("0069_add_upload_state");

	// Finalized before the backfill reaches it.
	await finalizeLegacyUpload(reserved);
	expect(await getState(reserved)).toMatchObject({ state: "ready" });

	await runBackfill();
	await applyMigration("0070_require_upload_state");

	const created = await insertLegacyUpload(true);
	expect(await getState(created)).toMatchObject({ state: "ready" });

	const pending = await insertLegacyUpload(false);
	expect(await getState(pending)).toMatchObject({ state: "uploading" });

	await finalizeLegacyUpload(pending);
	expect(await getState(pending)).toMatchObject({ state: "ready" });
});

it("leaves a state that a server writes itself alone", async () => {
	await applyMigration("0069_add_upload_state");

	const id = await insertLegacyUpload(false);

	await database.client`
		UPDATE public.uploads SET ready = false, state = 'processing' WHERE id = ${id}
	`;
	expect(await getState(id)).toEqual({ error: null, state: "processing" });

	await database.client`
		UPDATE public.uploads
		SET ready = false, state = 'failed', error = 'not a FASTQ file'
		WHERE id = ${id}
	`;
	expect(await getState(id)).toEqual({
		error: "not a FASTQ file",
		state: "failed",
	});

	await expect(
		database.client`UPDATE public.uploads SET state = 'ready' WHERE id = ${id}`,
	).rejects.toThrow("ck_uploads_error");
	await expect(
		database.client`UPDATE public.uploads SET state = 'unknown', error = NULL WHERE id = ${id}`,
	).rejects.toThrow("ck_uploads_state");
});
