import { seedUser } from "@virtool/data/auth/test/fixtures";
import { listDataMigrationFindings } from "@virtool/data/data-migrations/data";
import type { Db } from "@virtool/data/db/pg";
import { dataMigrations } from "@virtool/data/db/schema/dataMigrations";
import { legacySamples, sampleReads } from "@virtool/data/db/schema/samples";
import { uploads } from "@virtool/data/db/schema/uploads";
import {
	createTestDatabase,
	type TestDatabase,
} from "@virtool/data/db/test/fixtures";
import { createLogger } from "@virtool/logger";
import { MemoryStorage } from "@virtool/storage";
import { asc } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { sampleReadUploads } from "./bodies/sample-read-uploads";
import { executeDataMigration } from "./run";
import {
	restoreRetiredUploadSchema,
	sampleUploads,
} from "./test/retiredSchema";

let database: TestDatabase;
let db: Db;
let userId: number;

beforeAll(async () => {
	database = await createTestDatabase();
	db = database.db;
	await restoreRetiredUploadSchema(database.client);
	userId = await seedUser(db);
	await database.client`
		ALTER TABLE public.sample_reads DROP CONSTRAINT sample_reads_upload_key
	`;
}, 60_000);

afterAll(async () => {
	await database.drop();
});

beforeEach(async () => {
	await db.delete(dataMigrations);
	await db.delete(sampleReads);
	await db.delete(sampleUploads);
	await db.delete(uploads);
	await db.delete(legacySamples);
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
		sampleReadUploads,
	);

	expect(finished.error).toBeNull();

	return finished;
}

function takeId(rows: { id: number }[]): number {
	const [row] = rows;

	if (!row) {
		throw new Error("row not seeded");
	}

	return row.id;
}

async function seedSample(
	name: string,
	{ legacyId = null, ready = true }: SeedSampleOptions = {},
): Promise<number> {
	return takeId(
		await db
			.insert(legacySamples)
			.values({
				created_at: new Date(),
				legacy_id: legacyId,
				library_type: "normal",
				name,
				ready,
				user_id: userId,
			})
			.returning({ id: legacySamples.id }),
	);
}

type SeedSampleOptions = { legacyId?: string | null; ready?: boolean };

async function seedUpload(): Promise<number> {
	return takeId(
		await db
			.insert(uploads)
			.values({ state: "ready", ready: true, type: "reads", userId })
			.returning({ id: uploads.id }),
	);
}

/** Claim new uploads for a sample in order, and return their ids. */
async function seedClaims(sampleId: number, count: number): Promise<number[]> {
	const ids: number[] = [];

	for (let index = 0; index < count; index++) {
		const id = await seedUpload();
		await db.insert(sampleUploads).values({
			sample: String(sampleId),
			sample_id: sampleId,
			upload_id: id,
			index,
		});
		ids.push(id);
	}

	return ids;
}

async function seedRead(
	sampleId: number | null,
	position: 1 | 2,
	upload: number | null,
	sample = String(sampleId),
): Promise<number> {
	const name = `reads_${position}.fq.gz`;

	return takeId(
		await db
			.insert(sampleReads)
			.values({
				name,
				name_on_disk: name,
				sample,
				sample_id: sampleId,
				storage_key: `samples/${sample}/${name}`,
				upload,
			})
			.returning({ id: sampleReads.id }),
	);
}

async function listLinks() {
	return db
		.select({
			id: sampleReads.id,
			sampleId: sampleReads.sample_id,
			upload: sampleReads.upload,
		})
		.from(sampleReads)
		.orderBy(asc(sampleReads.id));
}

it("fills the sample id and upload of a read that has only a text key", async () => {
	const sampleId = await seedSample("legacy", { legacyId: "abcd1234" });
	const upload = await seedUpload();
	await db
		.insert(sampleUploads)
		.values({ sample: "abcd1234", upload_id: upload, index: 0 });
	const read = await seedRead(null, 1, null, "abcd1234");

	expect(await runAudit()).toMatchObject({
		status: "passed",
		summary: { sampleIdsRepaired: 1, uploadsRepaired: 1 },
	});
	expect(await listLinks()).toEqual([{ id: read, sampleId, upload }]);
});

it("fills null uploads by position, not by row order", async () => {
	const sampleId = await seedSample("paired");
	const [first, second] = await seedClaims(sampleId, 2);
	const readTwo = await seedRead(sampleId, 2, null);
	const readOne = await seedRead(sampleId, 1, null);

	expect(await runAudit()).toMatchObject({ status: "passed" });
	expect(await listLinks()).toEqual([
		{ id: readTwo, sampleId, upload: second },
		{ id: readOne, sampleId, upload: first },
	]);
});

it("gives reads that share an upload the uploads their samples claim", async () => {
	const one = await seedSample("one");
	const two = await seedSample("two");
	const [first, second] = await seedClaims(one, 2);
	const [other] = await seedClaims(two, 1);
	const reads = [
		await seedRead(one, 1, first as number),
		await seedRead(one, 2, first as number),
		await seedRead(two, 1, first as number),
	];

	expect(await runAudit()).toMatchObject({
		status: "passed",
		summary: { uploadsRepaired: 2 },
	});
	expect(await listLinks()).toEqual([
		{ id: reads[0], sampleId: one, upload: first },
		{ id: reads[1], sampleId: one, upload: second },
		{ id: reads[2], sampleId: two, upload: other },
	]);
});

it("repairs a read whose upload becomes shared during the repair", async () => {
	const sampleId = await seedSample("swapped");
	const [first, second] = await seedClaims(sampleId, 2);
	const readOne = await seedRead(sampleId, 1, second as number);
	const readTwo = await seedRead(sampleId, 2, null);

	expect(await runAudit()).toMatchObject({ status: "passed" });
	expect(await listLinks()).toEqual([
		{ id: readOne, sampleId, upload: first },
		{ id: readTwo, sampleId, upload: second },
	]);
});

it("accepts unfinished samples without reads and reads without a recorded source", async () => {
	const running = await seedSample("running", { ready: false });
	await seedClaims(running, 2);
	const unsourced = await seedSample("unsourced");
	const read = await seedRead(unsourced, 1, null);

	expect(await runAudit()).toMatchObject({
		status: "passed",
		summary: { unmatchedSampleUploads: 0, uploadsRepaired: 0 },
	});
	expect(await listLinks()).toEqual([
		{ id: read, sampleId: unsourced, upload: null },
	]);
});

it("reports rows that it can't repair and leaves them unchanged", async () => {
	const one = await seedSample("one", { legacyId: "abcd1234" });
	const two = await seedSample("two");
	const missing = await seedSample("missing");
	const shared = await seedUpload();
	const [unmatched] = await seedClaims(missing, 1);

	const readOne = await seedRead(one, 1, shared, String(one));
	const readTwo = await seedRead(two, 1, shared);
	const duplicate = await seedRead(null, 1, null, "abcd1234");
	const orphan = await seedRead(null, 1, null, "gone");
	const before = await listLinks();

	const finished = await runAudit();

	expect(finished).toMatchObject({ status: "failed" });
	expect(await listLinks()).toEqual(before);

	const findings = await listDataMigrationFindings(db, finished.id);

	expect(
		findings.map(({ code, subject, detail }) => ({ code, subject, detail })),
	).toEqual([
		{
			code: "duplicate_read_name",
			subject: `sample-read:${duplicate}`,
			detail: { sampleId: String(one) },
		},
		{
			code: "unknown_read_sample",
			subject: `sample-read:${orphan}`,
			detail: { sample: "gone" },
		},
		{
			code: "shared_upload",
			subject: `upload:${shared}`,
			detail: { readIds: [readOne, readTwo] },
		},
		{
			code: "unmatched_sample_upload",
			subject: expect.stringMatching(/^sample-upload:\d+$/),
			detail: { sampleId: String(missing), uploadId: unmatched },
		},
	]);
});
