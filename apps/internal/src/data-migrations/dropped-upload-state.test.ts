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
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { droppedUploadState } from "./bodies/dropped-upload-state";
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
		droppedUploadState,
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

async function seedSample(name: string, ready: boolean): Promise<number> {
	return takeId(
		await db
			.insert(legacySamples)
			.values({
				created_at: new Date(),
				library_type: "normal",
				name,
				ready,
				user_id: userId,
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

async function seedClaim(sampleId: number, uploadId: number): Promise<number> {
	return takeId(
		await db
			.insert(sampleUploads)
			.values({
				sample: String(sampleId),
				sample_id: sampleId,
				upload_id: uploadId,
				index: 0,
			})
			.returning({ id: sampleUploads.id }),
	);
}

it("passes when the new columns hold all of the state", async () => {
	const sampleId = await seedSample("matched", true);
	const upload = await seedUpload({ deletedAt: new Date(), removed: true });
	await seedClaim(sampleId, upload);
	await db.insert(sampleReads).values({
		name: "reads_1.fq.gz",
		name_on_disk: "reads_1.fq.gz",
		sample: String(sampleId),
		sample_id: sampleId,
		upload,
	});

	const goneId = await seedSample("gone", false);
	await seedClaim(goneId, await seedUpload({ reserved: true }));
	await db
		.insert(sampleUploads)
		.values({ sample: "gone", upload_id: await seedUpload(), index: 0 });
	await database.client`DELETE FROM legacy_samples WHERE id = ${goneId}`;

	expect(await runAudit()).toMatchObject({
		status: "passed",
		summary: { removedUploadsNotDeleted: 0, unmatchedSampleUploads: 0 },
	});
});

it("reports removed uploads with no deletion time and claims with no read", async () => {
	const removed = await seedUpload({ removed: true });
	const finishedId = await seedSample("finished", true);
	const runningId = await seedSample("running", false);
	const finishedUpload = await seedUpload();
	const runningUpload = await seedUpload();
	const finishedClaim = await seedClaim(finishedId, finishedUpload);
	const runningClaim = await seedClaim(runningId, runningUpload);

	const finished = await runAudit();

	expect(finished).toMatchObject({
		status: "failed",
		summary: { removedUploadsNotDeleted: 1, unmatchedSampleUploads: 2 },
	});

	const findings = await listDataMigrationFindings(db, finished.id);

	expect(
		findings.map(({ code, subject, detail }) => ({ code, subject, detail })),
	).toEqual([
		{
			code: "removed_upload_not_deleted",
			subject: `upload:${removed}`,
			detail: {},
		},
		{
			code: "unmatched_sample_upload",
			subject: `sample-upload:${finishedClaim}`,
			detail: { sampleId: String(finishedId), uploadId: finishedUpload },
		},
		{
			code: "unmatched_sample_upload",
			subject: `sample-upload:${runningClaim}`,
			detail: { sampleId: String(runningId), uploadId: runningUpload },
		},
	]);
});
