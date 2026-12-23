import { seedUser } from "@virtool/data/auth/test/fixtures";
import type { Db } from "@virtool/data/db/pg";
import { sampleReads } from "@virtool/data/db/schema/samples";
import { settings } from "@virtool/data/db/schema/settings";
import { tasks } from "@virtool/data/db/schema/tasks";
import { uploads } from "@virtool/data/db/schema/uploads";
import { uploadUsageSnapshots } from "@virtool/data/db/schema/uploadUsageSnapshots";
import { users } from "@virtool/data/db/schema/users";
import {
	createTestDatabase,
	type TestDatabase,
} from "@virtool/data/db/test/fixtures";
import { seedSettings } from "@virtool/data/settings/test/fixtures";
import { createLogger, type Logger } from "@virtool/logger";
import type { StorageBackend } from "@virtool/storage";
import { MemoryStorage } from "@virtool/storage";
import { streamOf } from "@virtool/storage/test/fixtures";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runTask } from "../framework/run";
import {
	claimTask,
	createTaskTestContext,
	readTaskRow,
	seedTaskRow,
} from "../testing/tasks";
import { reapOrphanedUploadsTask } from "./reap-orphaned-uploads";
import type { TaskContext } from "./registry";

const DEFAULT_AGE_DAYS = 30;

const logger: Logger = createLogger({ name: "test", level: "silent" });

let database: TestDatabase;
let db: Db;
let storage: MemoryStorage;
let ctx: TaskContext;
let userId: number;

beforeAll(async () => {
	database = await createTestDatabase();
	db = database.db;
}, 60_000);

afterAll(async () => {
	await database.drop();
});

beforeEach(async () => {
	await db.delete(uploadUsageSnapshots);
	await db.delete(sampleReads);
	await db.delete(uploads);
	await db.delete(users);
	await db.delete(tasks);
	await db.delete(settings);

	storage = new MemoryStorage();
	ctx = createTaskTestContext({ db, storage });
	userId = await seedUser(db);
});

const HOUR = 60 * 60 * 1000;

/**
 * Seed an unfinished upload with an object behind it, aged one hour past
 * `ageDays`.
 */
async function seedUpload(
	index: number,
	ageDays: number = DEFAULT_AGE_DAYS,
	overrides: Partial<typeof uploads.$inferInsert> = {},
): Promise<{ id: number; key: string }> {
	const key = `uploads/upload-${index}`;

	await storage.write(key, streamOf(key));

	const [row] = await db
		.insert(uploads)
		.values({
			createdAt: new Date(Date.now() - (ageDays * 24 + 1) * HOUR),
			name: `reads-${index}.fq.gz`,
			nameOnDisk: `disk-${index}`,
			ready: false,
			size: 10,
			storageKey: key,
			type: "reads",
			userId,
			...overrides,
		})
		.returning({ id: uploads.id });

	if (row === undefined) {
		throw new Error("failed to seed an upload");
	}

	return { id: row.id, key };
}

/** Seed a finished upload that is marked as deleted and still has its object. */
function seedDeleted(index: number) {
	return seedUpload(index, 0, { deletedAt: new Date(), ready: true });
}

async function findUpload(uploadId: number) {
	const [row] = await db.select().from(uploads).where(eq(uploads.id, uploadId));

	return row;
}

function refusingStorage(): StorageBackend {
	return {
		read: (key) => storage.read(key),
		write: (key, data) => storage.write(key, data),
		list: (prefix) => storage.list(prefix),
		size: (key) => storage.size(key),
		delete: async () => {
			throw new Error("bucket refused the delete");
		},
	};
}

async function run(context: TaskContext = ctx, signal?: AbortSignal) {
	const task = await claimTask(db, reapOrphanedUploadsTask);

	const outcome = await runTask({
		db,
		def: reapOrphanedUploadsTask,
		task,
		ctx: context,
		logger,
		signal: signal ?? new AbortController().signal,
	});

	return { outcome, task };
}

describe("reapOrphanedUploadsTask", () => {
	it("deletes unfinished and deleted uploads and finishes the task", async () => {
		const unfinished = await seedUpload(0);
		const deleted = await seedDeleted(1);

		const { outcome, task } = await run();

		expect(outcome).toEqual({ status: "completed" });

		expect(await readTaskRow(db, task.id)).toMatchObject({
			complete: true,
			error: null,
			progress: 100,
			step: "reap",
		});

		for (const upload of [unfinished, deleted]) {
			expect(await findUpload(upload.id)).toBeUndefined();
			await expect(storage.size(upload.key)).rejects.toThrow();
		}
	});

	it("keeps the row of a deleted upload that a read names, without its key", async () => {
		const deleted = await seedDeleted(0);

		await db.insert(sampleReads).values({
			sample: "sample-1",
			name: "reads_1.fq.gz",
			name_on_disk: "reads_1.fq.gz",
			storage_key: "samples/sample-1/reads_1.fq.gz",
			upload: deleted.id,
		});

		await run();

		expect(await findUpload(deleted.id)).toMatchObject({ storageKey: null });
		await expect(storage.size(deleted.key)).rejects.toThrow();
	});

	it("keeps unfinished uploads younger than the default age", async () => {
		const young = await seedUpload(0, DEFAULT_AGE_DAYS - 1);

		await run();

		expect(await findUpload(young.id)).toMatchObject({ deletedAt: null });
	});

	it("applies the configured age to unfinished uploads", async () => {
		await seedSettings(db, { uploadSweepAgeDays: 10 });

		const old = await seedUpload(0, 10);
		const young = await seedUpload(1, 9);

		await run();

		expect(await findUpload(old.id)).toBeUndefined();
		expect(await findUpload(young.id)).toMatchObject({ deletedAt: null });
	});

	it("records the upload usage after the sweep", async () => {
		await seedUpload(0);
		await seedDeleted(1);
		await seedUpload(2, 0, { ready: true, size: 25 });

		const { task } = await run();

		expect(await db.select().from(uploadUsageSnapshots)).toMatchObject([
			{
				task_id: task.id,
				pending_count: 0,
				kept_count: 1,
				pending_size: 0,
				kept_size: 25,
			},
		]);
	});

	it("records the upload usage and deletes nothing when the sweep is disabled", async () => {
		await seedSettings(db, { uploadSweepEnabled: false });

		const unfinished = await seedUpload(0);
		const deleted = await seedDeleted(1);

		const { task } = await run();

		expect(await db.select().from(uploadUsageSnapshots)).toMatchObject([
			{
				task_id: task.id,
				pending_count: 2,
				kept_count: 0,
				pending_size: 10,
				kept_size: 0,
			},
		]);

		for (const { id, key } of [unfinished, deleted]) {
			expect(await findUpload(id)).toMatchObject({ storageKey: key });
		}
	});

	it("deletes nothing and completes when the sweep is disabled", async () => {
		await seedSettings(db, { uploadSweepEnabled: false });

		const kept = [await seedUpload(0), await seedDeleted(1)];

		const { outcome } = await run();

		expect(outcome).toEqual({ status: "completed" });

		for (const { id, key } of kept) {
			expect(await findUpload(id)).toMatchObject({ storageKey: key });
			await expect(storage.size(key)).resolves.toBeGreaterThan(0);
		}
	});

	it("fails uploads stranded by an ended task, even when the sweep is disabled", async () => {
		await seedSettings(db, { uploadSweepEnabled: false });

		const taskId = await seedTaskRow(db, "process_upload");
		await db
			.update(tasks)
			.set({ complete: true, error: "Error: crashed" })
			.where(eq(tasks.id, taskId));
		const { id } = await seedUpload(0, 0, { taskId });

		await run();

		expect(await findUpload(id)).toMatchObject({ state: "failed" });
	});

	it("completes with nothing to delete", async () => {
		const { outcome, task } = await run();

		expect(outcome).toEqual({ status: "completed" });

		expect(await readTaskRow(db, task.id)).toMatchObject({
			complete: true,
			error: null,
			progress: 100,
		});
	});

	// A refused delete must not fail the sweep. The rows keep their keys, so the
	// next run tries again.
	it("completes when storage refuses a delete, and the next run retries", async () => {
		const unfinished = await seedUpload(0);
		const deleted = await seedDeleted(1);

		const { outcome } = await run(
			createTaskTestContext({ db, storage: refusingStorage() }),
		);

		expect(outcome).toEqual({ status: "completed" });

		for (const upload of [unfinished, deleted]) {
			expect(await findUpload(upload.id)).toMatchObject({
				storageKey: upload.key,
			});
		}

		expect(await findUpload(unfinished.id)).toMatchObject({
			deletedAt: expect.any(Date),
		});

		await run();

		for (const upload of [unfinished, deleted]) {
			expect(await findUpload(upload.id)).toBeUndefined();
			await expect(storage.size(upload.key)).rejects.toThrow();
		}
	});

	// `runTask` awaits the body rather than racing it, so a sweep that ignored the
	// signal would hold the drain open and write on past the claim's release.
	it("stops sweeping when the run is aborted", async () => {
		const first = await seedUpload(0);
		const second = await seedUpload(1);

		const controller = new AbortController();

		// Aborts as the first object goes, so the check between iterations is what
		// stops the sweep. Aborting up front would never reach the body at all.
		const abortingOnDelete: StorageBackend = {
			...refusingStorage(),
			delete: async (key) => {
				await storage.delete(key);
				controller.abort();
			},
		};

		const { outcome } = await run(
			createTaskTestContext({ db, storage: abortingOnDelete }),
			controller.signal,
		);

		expect(outcome).toEqual({ status: "aborted" });

		expect(await findUpload(first.id)).toBeUndefined();
		expect(await findUpload(second.id)).toMatchObject({ deletedAt: null });
		await expect(storage.size(second.key)).resolves.toBeGreaterThan(0);
	});
});
