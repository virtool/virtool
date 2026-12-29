import { seedUser } from "@virtool/data/auth/test/fixtures";
import { listDataMigrationFindings } from "@virtool/data/data-migrations/data";
import type { Db } from "@virtool/data/db/pg";
import { dataMigrations } from "@virtool/data/db/schema/dataMigrations";
import { legacySamples, sampleReads } from "@virtool/data/db/schema/samples";
import {
	createTestDatabase,
	type TestDatabase,
} from "@virtool/data/db/test/fixtures";
import { createLogger } from "@virtool/logger";
import { MemoryStorage } from "@virtool/storage";
import { asc } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { retiredUploadState } from "./bodies/retired-upload-state";
import { executeDataMigration } from "./run";
import {
	restoreRetiredUploadSchema,
	sampleUploads,
	retiredUploads as uploads,
} from "./test/retiredSchema";

let database: TestDatabase;
let db: Db;
let userId: number;

beforeAll(async () => {
	database = await createTestDatabase();
	db = database.db;
	await restoreRetiredUploadSchema(database.client);
	userId = await seedUser(db);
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
		retiredUploadState,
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
	overrides: Partial<typeof legacySamples.$inferInsert> = {},
): Promise<number> {
	return takeId(
		await db
			.insert(legacySamples)
			.values({
				created_at: new Date(),
				library_type: "normal",
				name,
				ready: false,
				user_id: userId,
				...overrides,
			})
			.returning({ id: legacySamples.id }),
	);
}

async function seedUpload(
	overrides: Partial<typeof uploads.$inferInsert> = {},
): Promise<number> {
	return takeId(
		await db
			.insert(uploads)
			.values({ ready: true, type: "reads", userId, ...overrides })
			.returning({ id: uploads.id }),
	);
}

async function seedClaim(
	sampleId: number,
	uploadId: number,
	index: number,
): Promise<number> {
	return takeId(
		await db
			.insert(sampleUploads)
			.values({
				sample: String(sampleId),
				sample_id: sampleId,
				upload_id: uploadId,
				index,
			})
			.returning({ id: sampleUploads.id }),
	);
}

async function seedRead(
	sampleId: number,
	name: string,
	upload: number | null,
): Promise<void> {
	await db.insert(sampleReads).values({
		name,
		name_on_disk: name,
		sample: String(sampleId),
		sample_id: sampleId,
		upload,
	});
}

async function listReads() {
	return db
		.select({
			name: sampleReads.name,
			sampleId: sampleReads.sample_id,
			storageKey: sampleReads.storage_key,
			upload: sampleReads.upload,
		})
		.from(sampleReads)
		.orderBy(asc(sampleReads.sample_id), asc(sampleReads.name));
}

it("fills deleted_at on uploads that have only removed", async () => {
	const removedAt = new Date("2022-01-01T00:00:00Z");
	const deletedAt = new Date("2023-01-01T00:00:00Z");
	const dated = await seedUpload({ removed: true, removedAt });
	const undated = await seedUpload({ removed: true });
	const both = await seedUpload({ deletedAt, removed: true, removedAt });
	const live = await seedUpload();

	expect(await runAudit()).toMatchObject({
		status: "passed",
		summary: { uploadsMarkedDeleted: 2 },
	});
	expect(
		await db
			.select({ id: uploads.id, deletedAt: uploads.deletedAt })
			.from(uploads)
			.orderBy(asc(uploads.id)),
	).toEqual([
		{ id: dated, deletedAt: removedAt },
		{ id: undated, deletedAt: expect.any(Date) },
		{ id: both, deletedAt },
		{ id: live, deletedAt: null },
	]);
});

it("adds missing pending reads in claim order", async () => {
	const sampleId = await seedSample("running");
	// The second upload has the lower id, so id order would fail.
	const second = await seedUpload();
	const first = await seedUpload();
	await seedClaim(sampleId, second, 1);
	await seedClaim(sampleId, first, 0);

	const legacyId = await seedSample("legacy", { legacy_id: "abcd1234" });
	const legacyUpload = await seedUpload();
	await db
		.insert(sampleUploads)
		.values({ sample: "abcd1234", upload_id: legacyUpload, index: 0 });

	const expected = [
		{ name: "reads_1.fq.gz", sampleId, storageKey: null, upload: first },
		{ name: "reads_2.fq.gz", sampleId, storageKey: null, upload: second },
		{
			name: "reads_1.fq.gz",
			sampleId: legacyId,
			storageKey: null,
			upload: legacyUpload,
		},
	];

	expect(await runAudit()).toMatchObject({
		status: "passed",
		summary: { pendingReadsCreated: 3 },
	});
	expect(await listReads()).toEqual(expected);

	await db.delete(dataMigrations);

	expect(await runAudit()).toMatchObject({
		status: "passed",
		summary: { pendingReadsCreated: 0 },
	});
	expect(await listReads()).toEqual(expected);
});

it("leaves existing reads alone and ignores claims of samples that are gone", async () => {
	const sampleId = await seedSample("running");
	const upload = await seedUpload();
	await seedClaim(sampleId, upload, 0);
	await seedRead(sampleId, "reads_1.fq.gz", upload);
	await db
		.insert(sampleUploads)
		.values({ sample: "gone", upload_id: await seedUpload(), index: 0 });

	expect(await runAudit()).toMatchObject({
		status: "passed",
		summary: { pendingReadsCreated: 0, unmatchedSampleUploads: 0 },
	});
	expect(await listReads()).toMatchObject([{ sampleId, upload }]);
});

it("reports claims that it can't give a read", async () => {
	const finishedId = await seedSample("finished", { ready: true });
	const runningId = await seedSample("running");
	const finishedUpload = await seedUpload();
	const takenUpload = await seedUpload();
	const finishedClaim = await seedClaim(finishedId, finishedUpload, 0);
	const takenClaim = await seedClaim(runningId, takenUpload, 0);
	await seedRead(finishedId, "reads_1.fq.gz", takenUpload);

	const finished = await runAudit();

	expect(finished).toMatchObject({
		status: "failed",
		summary: { pendingReadsCreated: 0, unmatchedSampleUploads: 2 },
	});

	const findings = await listDataMigrationFindings(db, finished.id);

	expect(
		findings.map(({ code, subject, detail }) => ({ code, subject, detail })),
	).toEqual([
		{
			code: "unmatched_sample_upload",
			subject: `sample-upload:${finishedClaim}`,
			detail: { sampleId: String(finishedId), uploadId: finishedUpload },
		},
		{
			code: "unmatched_sample_upload",
			subject: `sample-upload:${takenClaim}`,
			detail: { sampleId: String(runningId), uploadId: takenUpload },
		},
	]);
});
