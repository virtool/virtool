import { seedUser } from "@virtool/data/auth/test/fixtures";
import type { Db } from "@virtool/data/db/pg";
import {
	createTestDatabase,
	type TestDatabase,
} from "@virtool/data/db/test/fixtures";
import {
	createPendingUpload,
	finalizePendingUpload,
	getUpload,
} from "@virtool/data/uploads/data";
import { createLogger, type Logger } from "@virtool/logger";
import { MemoryStorage } from "@virtool/storage";
import { streamOf } from "@virtool/storage/test/fixtures";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runTask } from "../framework/run";
import { acquireOrThrow, createTaskTestContext } from "../testing/tasks";
import { processUploadTask } from "./process-upload";

const logger: Logger = createLogger({ name: "test", level: "silent" });

const CONTENTS = "@read1\nACGT\n+\nIIII\n";

let database: TestDatabase;
let db: Db;
let storage: MemoryStorage;

beforeAll(async () => {
	database = await createTestDatabase();
	db = database.db;
}, 60_000);

afterAll(async () => {
	await database.drop();
});

beforeEach(() => {
	storage = new MemoryStorage();
});

let userCount = 0;

async function finalizeUpload(): Promise<number> {
	userCount += 1;
	const userId = await seedUser(db, { username: `user-${userCount}` });
	const { upload, storageKey } = await createPendingUpload(db, {
		expectedSize: CONTENTS.length,
		name: "reads.fq",
		type: "reads",
		userId,
	});
	await storage.write(storageKey, streamOf(CONTENTS));
	await finalizePendingUpload(db, storage, upload.id, userId);

	return upload.id;
}

async function run(signal = new AbortController().signal) {
	return runTask({
		ctx: createTaskTestContext({ db, storage }),
		db,
		def: processUploadTask,
		logger,
		signal,
		task: await acquireOrThrow(db, "process_upload"),
	});
}

describe("processUploadTask", () => {
	it("makes the upload it was queued for ready", async () => {
		const uploadId = await finalizeUpload();

		expect(await run()).toEqual({ status: "completed" });
		expect(await getUpload(db, uploadId)).toMatchObject({ state: "ready" });
	});

	it("fails the upload when the task fails", async () => {
		const uploadId = await finalizeUpload();
		storage.read = () => {
			throw new Error("storage is down");
		};

		expect(await run()).toMatchObject({ status: "failed" });
		expect(await getUpload(db, uploadId)).toMatchObject({
			error: "The file could not be processed.",
			state: "failed",
		});
	}, 20_000);

	it("leaves the upload processing when the task is aborted", async () => {
		const uploadId = await finalizeUpload();
		const controller = new AbortController();
		storage.read = () => {
			controller.abort();
			throw new Error("storage is down");
		};

		expect(await run(controller.signal)).toEqual({ status: "aborted" });
		expect(await getUpload(db, uploadId)).toMatchObject({
			state: "processing",
		});
	});
});
