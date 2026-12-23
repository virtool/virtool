import type { UploadType } from "@virtool/contracts";
import { MemoryStorage } from "@virtool/storage";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { seedUser } from "../auth/test/fixtures";
import type { Db } from "../db/pg";
import { takeFirstOrThrow } from "../db/rows";
import { instruments } from "../db/schema/instruments";
import { runs } from "../db/schema/runs";
import { tasks } from "../db/schema/tasks";
import { uploads } from "../db/schema/uploads";
import { users } from "../db/schema/users";
import { createTestDatabase, type TestDatabase } from "../db/test/fixtures";
import { testLogger } from "../test/logger";
import {
	createPendingUpload,
	deleteUpload,
	finalizePendingUpload,
	getUpload,
} from "./data";
import { processUploads } from "./process";
import { ILLUMINA_FASTQ, ILLUMINA_HEADER } from "./test/fixtures";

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

beforeEach(async () => {
	await db.delete(uploads);
	await db.delete(tasks);
	await db.delete(runs);
	await db.delete(instruments);
	await db.delete(users);
	storage = new MemoryStorage();
});

/** Finalize an upload of `contents` and return its id. */
async function finalize(
	contents: Uint8Array | string,
	type: UploadType = "reads",
): Promise<number> {
	const bytes = Buffer.from(contents);
	const userId = await seedUser(db, { username: crypto.randomUUID() });
	const { upload, storageKey } = await createPendingUpload(db, {
		name: "reads.fq",
		type,
		userId,
		expectedSize: bytes.length,
	});
	await storage.write(
		storageKey,
		(async function* () {
			yield bytes;
		})(),
	);
	await finalizePendingUpload(db, storage, upload.id, userId);

	return upload.id;
}

function process(signal = new AbortController().signal) {
	return processUploads(db, storage, testLogger, {
		retryDelaysMs: [0, 0],
		signal,
	});
}

describe("processUploads", () => {
	it("records the header and creates the instrument and run", async () => {
		const uploadId = await finalize(ILLUMINA_FASTQ);

		await process();

		const run = takeFirstOrThrow(await db.select().from(runs));
		expect(run).toMatchObject({
			flowcell: ILLUMINA_HEADER.flowcell,
			origin: "detected",
			runNumber: ILLUMINA_HEADER.runNumber,
		});
		expect(await db.select().from(instruments)).toMatchObject([
			{ id: run.instrumentId, serial: ILLUMINA_HEADER.instrument },
		]);
		expect(await getUpload(db, uploadId)).toMatchObject({
			header: ILLUMINA_HEADER,
			run: { id: run.id, name: run.name },
			state: "ready",
		});
	});

	it("processes every upload, whatever happens to the others", async () => {
		const damaged = await finalize(Buffer.from([0x1f, 0x8b, 0xff, 0xff, 0xff]));
		const first = await finalize(ILLUMINA_FASTQ);
		const second = await finalize(ILLUMINA_FASTQ);

		await process();

		expect(await getUpload(db, damaged)).toMatchObject({ state: "failed" });
		expect(await getUpload(db, first)).toMatchObject({ state: "ready" });
		expect(await getUpload(db, second)).toMatchObject({ state: "ready" });
		expect(await db.select().from(runs)).toHaveLength(1);
	});

	it("can run more than once at the same time", async () => {
		const uploadId = await finalize(ILLUMINA_FASTQ);

		await Promise.all([process(), process()]);

		expect(await db.select().from(runs)).toHaveLength(1);
		expect(await getUpload(db, uploadId)).toMatchObject({ state: "ready" });
	});

	it("makes a file in an unrecognised format ready with no run", async () => {
		const uploadId = await finalize("@read1\nACGT\n+\nIIII\n");

		await process();

		expect(await getUpload(db, uploadId)).toMatchObject({
			header: null,
			run: null,
			state: "ready",
		});
	});

	it("does not read an upload that is not reads", async () => {
		const uploadId = await finalize(ILLUMINA_FASTQ, "subtraction");

		await process();

		expect(await getUpload(db, uploadId)).toMatchObject({
			header: null,
			state: "ready",
		});
	});

	it("fails a file that can't be decompressed", async () => {
		const uploadId = await finalize(
			Buffer.from([0x1f, 0x8b, 0xff, 0xff, 0xff, 0xff]),
		);

		await process();

		expect(await getUpload(db, uploadId)).toMatchObject({
			error: "The file is damaged and can't be decompressed.",
			state: "failed",
		});
	});

	it("retries a read that storage refuses", async () => {
		const uploadId = await finalize(ILLUMINA_FASTQ);
		const read = storage.read.bind(storage);
		let attempts = 0;
		storage.read = (key) => {
			attempts += 1;
			if (attempts < 3) {
				throw new Error("storage is down");
			}
			return read(key);
		};

		await process();

		expect(await getUpload(db, uploadId)).toMatchObject({
			state: "ready",
		});
	});

	it("fails the upload when storage stays down", async () => {
		const uploadId = await finalize(ILLUMINA_FASTQ);
		storage.read = () => {
			throw new Error("storage is down");
		};

		await process();

		expect(await getUpload(db, uploadId)).toMatchObject({
			error: "The file could not be processed.",
			state: "failed",
		});
	});

	it("leaves the upload processing when it is interrupted", async () => {
		const uploadId = await finalize(ILLUMINA_FASTQ);
		const controller = new AbortController();
		storage.read = () => {
			controller.abort();
			throw new Error("storage is down");
		};

		await expect(process(controller.signal)).rejects.toThrow();
		expect(await getUpload(db, uploadId)).toMatchObject({
			state: "processing",
		});
	});

	it("does nothing to an upload deleted before it runs", async () => {
		const uploadId = await finalize(ILLUMINA_FASTQ);
		await deleteUpload(db, storage, testLogger, uploadId);

		await process();

		expect(await db.select().from(runs)).toHaveLength(0);
	});
});
