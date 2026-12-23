import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { seedUser } from "../auth/test/fixtures";
import { sampleReads } from "../db/schema/samples";
import { uploads } from "../db/schema/uploads";
import { uploadUsageSnapshots } from "../db/schema/uploadUsageSnapshots";
import { users } from "../db/schema/users";
import { createTestDatabase, type TestDatabase } from "../db/test/fixtures";
import { listUploadUsage, recordUploadUsage } from "./usage";

const DAY = 24 * 60 * 60 * 1000;
const AGE_SECONDS = 30 * 24 * 60 * 60;

let database: TestDatabase;
let userId: number;

beforeAll(async () => {
	database = await createTestDatabase();
}, 60_000);

afterAll(async () => {
	await database.drop();
});

beforeEach(async () => {
	await database.db.delete(uploadUsageSnapshots);
	await database.db.delete(sampleReads);
	await database.db.delete(uploads);
	await database.db.delete(users);

	userId = await seedUser(database.db);
});

let seeded = 0;

async function seedUpload(
	overrides: Partial<typeof uploads.$inferInsert> = {},
): Promise<number> {
	seeded += 1;

	const [row] = await database.db
		.insert(uploads)
		.values({
			createdAt: new Date(),
			name: `reads-${seeded}.fq.gz`,
			nameOnDisk: `disk-${seeded}`,
			ready: true,
			size: 10,
			storageKey: `uploads/upload-${seeded}`,
			state: overrides.ready === false ? "uploading" : "ready",
			type: "reads",
			userId,
			...overrides,
		})
		.returning({ id: uploads.id });

	if (row === undefined) {
		throw new Error("failed to seed an upload");
	}

	return row.id;
}

async function seedRead(uploadId: number) {
	await database.db.insert(sampleReads).values({
		sample: `sample-${uploadId}`,
		name: "reads_1.fq.gz",
		name_on_disk: "reads_1.fq.gz",
		storage_key: `samples/sample-${uploadId}/reads_1.fq.gz`,
		upload: uploadId,
	});
}

function record(taskId = 1, recordedAt?: Date) {
	return recordUploadUsage(database.db, taskId, AGE_SECONDS, recordedAt);
}

const EMPTY = { keptCount: 0, keptSize: 0, pendingCount: 0, pendingSize: 0 };

describe("recordUploadUsage", () => {
	it("records no uploads", async () => {
		const recordedAt = new Date("2026-09-11T12:00:00Z");

		await expect(record(1, recordedAt)).resolves.toEqual({
			...EMPTY,
			recordedAt,
		});
	});

	it("keeps a live upload and counts its size", async () => {
		await seedUpload({ size: 25 });

		await expect(record()).resolves.toMatchObject({
			...EMPTY,
			keptCount: 1,
			keptSize: 25,
		});
	});

	it("keeps a young unfinished upload without its size", async () => {
		await seedUpload({ ready: false, createdAt: new Date(Date.now() - DAY) });

		await expect(record()).resolves.toMatchObject({ ...EMPTY, keptCount: 1 });
	});

	it("keeps an unfinished upload with no creation time", async () => {
		await seedUpload({ ready: false, createdAt: null });

		await expect(record()).resolves.toMatchObject({ ...EMPTY, keptCount: 1 });
	});

	it("counts a stale unfinished upload as pending without its size", async () => {
		await seedUpload({
			ready: false,
			createdAt: new Date(Date.now() - 31 * DAY),
		});

		await expect(record()).resolves.toMatchObject({
			...EMPTY,
			pendingCount: 1,
		});
	});

	it("counts a deleted upload with a key as pending", async () => {
		await seedUpload({ deletedAt: new Date(), size: 40 });

		await expect(record()).resolves.toMatchObject({
			...EMPTY,
			pendingCount: 1,
			pendingSize: 40,
		});
	});

	it("counts a deleted upload with a key that a read names as pending", async () => {
		const id = await seedUpload({ deletedAt: new Date(), size: 40 });
		await seedRead(id);

		await expect(record()).resolves.toMatchObject({
			...EMPTY,
			pendingCount: 1,
			pendingSize: 40,
		});
	});

	it("counts an unnamed deleted upload without a key as pending", async () => {
		await seedUpload({ deletedAt: new Date(), storageKey: null });

		await expect(record()).resolves.toMatchObject({
			...EMPTY,
			pendingCount: 1,
		});
	});

	it("keeps a deleted upload without a key that a read names", async () => {
		const id = await seedUpload({ deletedAt: new Date(), storageKey: null });
		await seedRead(id);

		await expect(record()).resolves.toMatchObject({ ...EMPTY, keptCount: 1 });
	});

	it("adds up each group", async () => {
		await seedUpload({ size: 10 });
		await seedUpload({ size: 20 });
		await seedUpload({ deletedAt: new Date(), size: 30 });
		await seedUpload({ deletedAt: new Date(), size: 40 });
		await seedUpload({ ready: false, createdAt: new Date(Date.now() - DAY) });

		await expect(record()).resolves.toMatchObject({
			keptCount: 3,
			keptSize: 30,
			pendingCount: 2,
			pendingSize: 70,
		});
	});

	it("does not record the same task twice", async () => {
		const first = new Date("2026-09-11T11:00:00Z");
		const retry = new Date("2026-09-11T12:00:00Z");

		await record(1, first);
		await seedUpload();
		await record(1, retry);

		await expect(listUploadUsage(database.db)).resolves.toEqual([
			{ ...EMPTY, recordedAt: first },
		]);
	});

	it("expires snapshots older than 30 days", async () => {
		const recordedAt = new Date("2026-09-11T12:00:00Z");
		const kept = new Date("2026-08-12T12:00:00Z");

		await database.db.insert(uploadUsageSnapshots).values([
			{
				task_id: 1,
				recorded_at: new Date("2026-08-12T11:59:59Z"),
				pending_count: 1,
				kept_count: 1,
				pending_size: 10,
				kept_size: 10,
			},
			{
				task_id: 2,
				recorded_at: kept,
				pending_count: 2,
				kept_count: 3,
				pending_size: 20,
				kept_size: 30,
			},
		]);

		await record(3, recordedAt);

		await expect(listUploadUsage(database.db)).resolves.toEqual([
			{
				keptCount: 3,
				keptSize: 30,
				pendingCount: 2,
				pendingSize: 20,
				recordedAt: kept,
			},
			{ ...EMPTY, recordedAt },
		]);
	});
});

describe("listUploadUsage", () => {
	it("lists snapshots from oldest to newest", async () => {
		const older = new Date("2026-09-11T10:00:00Z");
		const newer = new Date("2026-09-11T11:00:00Z");

		await database.db.insert(uploadUsageSnapshots).values([
			{
				task_id: 2,
				recorded_at: newer,
				pending_count: 2,
				kept_count: 4,
				pending_size: 20,
				kept_size: 40,
			},
			{
				task_id: 1,
				recorded_at: older,
				pending_count: 1,
				kept_count: 3,
				pending_size: 10,
				kept_size: 30,
			},
		]);

		await expect(listUploadUsage(database.db)).resolves.toEqual([
			{
				keptCount: 3,
				keptSize: 30,
				pendingCount: 1,
				pendingSize: 10,
				recordedAt: older,
			},
			{
				keptCount: 4,
				keptSize: 40,
				pendingCount: 2,
				pendingSize: 20,
				recordedAt: newer,
			},
		]);
	});
});
