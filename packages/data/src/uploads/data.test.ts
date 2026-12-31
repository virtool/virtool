import type { JobState } from "@virtool/contracts";
import { MemoryStorage } from "@virtool/storage";
import { eq } from "drizzle-orm";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	onTestFinished,
	vi,
} from "vitest";
import { seedUser } from "../auth/test/fixtures";
import type { Db, DbOrTx, PgClient } from "../db/pg";
import { takeFirstOrThrow } from "../db/rows";
import { instruments } from "../db/schema/instruments";
import { jobs } from "../db/schema/jobs";
import { legacyReferences } from "../db/schema/references";
import { runs } from "../db/schema/runs";
import { sampleReads } from "../db/schema/samples";
import { subtractions } from "../db/schema/subtractions";
import { tasks } from "../db/schema/tasks";
import { type UploadRow, uploads as uploadsTable } from "../db/schema/uploads";
import { users } from "../db/schema/users";
import { createTestDatabase, type TestDatabase } from "../db/test/fixtures";
import { createEmitter } from "../events/emit";
import { findRuns, upsertInstrumentAndRun } from "../runs/data";
import {
	createSubtraction,
	SubtractionUploadNotFoundError,
} from "../subtraction/data";
import { getBackendPid, waitForLockWait } from "../test/locks";
import { testLogger } from "../test/logger";
import {
	cancelPendingUpload,
	createPendingUpload,
	createUpload,
	deleteUpload,
	failUploadProcessing,
	finalizePendingUpload,
	findUploads,
	getDeletedUploadSweepReport,
	getUpload,
	getUploadFile,
	lockUnclaimedUploads,
	lockUploadForUse,
	reapStaleUploads,
	requeueUploadProcessing,
	retryUploadProcessing,
	sweepDeletedUploads,
	UploadIncompleteError,
	UploadNotFoundError,
	UploadNotReadyError,
	UploadReservedError,
	UploadSizeMismatchError,
} from "./data";

let database: TestDatabase;
let db: Db;

beforeAll(async () => {
	database = await createTestDatabase();
	db = database.db;
}, 60_000);

afterAll(async () => {
	await database.drop();
});

afterEach(() => {
	vi.restoreAllMocks();
});

beforeEach(async () => {
	await db.delete(sampleReads);
	await db.delete(subtractions);
	await db.delete(legacyReferences);
	await db.delete(jobs);
	await db.delete(uploadsTable);
	await db.delete(tasks);
	await db.delete(runs);
	await db.delete(instruments);
	await db.delete(users);
});

async function* bodyOf(text: string): AsyncIterable<Uint8Array> {
	yield new TextEncoder().encode(text);
}

type SeedOverrides = Partial<typeof uploadsTable.$inferInsert>;

/** Seed a subtraction made from `uploadId` by a job in `state`. */
async function seedSubtraction(
	conn: DbOrTx,
	userId: number,
	uploadId: number,
	state: JobState,
	deleted = false,
): Promise<void> {
	const job = takeFirstOrThrow(
		await conn
			.insert(jobs)
			.values({
				created_at: new Date(),
				state,
				user_id: userId,
				workflow: "create_subtraction",
			})
			.returning({ id: jobs.id }),
	);

	await conn.insert(subtractions).values({
		deleted,
		job_id: job.id,
		name: "Arabidopsis",
		upload_id: uploadId,
		user_id: userId,
	});
}

/** Seed a reference imported from `uploadId` by a task with these values. */
async function seedImport(
	userId: number,
	uploadId: number,
	task: { complete: boolean; error?: string },
): Promise<void> {
	const { id: taskId } = takeFirstOrThrow(
		await db
			.insert(tasks)
			.values({ created_at: new Date(), type: "import_reference", ...task })
			.returning({ id: tasks.id }),
	);

	await db.insert(legacyReferences).values({
		name: "Imported",
		task_id: taskId,
		upload_id: uploadId,
		user_id: userId,
	});
}

async function seedUpload(
	userId: number,
	overrides: SeedOverrides = {},
): Promise<UploadRow> {
	const [row] = await db
		.insert(uploadsTable)
		.values({
			createdAt: new Date(),
			name: "reads.fq.gz",
			nameOnDisk: `disk-${Math.random()}`,
			state: "ready",
			size: 10,
			storageKey: `uploads/${Math.random()}`,
			type: "reads",
			uploadedAt: new Date(),
			userId,
			...overrides,
		})
		.returning();
	return row as UploadRow;
}

async function seedPendingRead(
	uploadId: number,
	conn: DbOrTx = db,
): Promise<void> {
	await conn.insert(sampleReads).values({
		sample: `sample-${uploadId}`,
		name: "reads_1.fq.gz",
		name_on_disk: "reads_1.fq.gz",
		upload: uploadId,
	});
}

describe("createUpload", () => {
	it("writes the body to storage and inserts a ready row", async () => {
		const userId = await seedUser(db, { username: "bob" });
		const storage = new MemoryStorage();

		const upload = await createUpload(db, storage, {
			name: "external.fa.gz",
			type: "reference",
			userId,
			body: bodyOf("hello"),
		});

		expect(upload).toMatchObject({
			name: "external.fa.gz",
			type: "reference",
			state: "ready",
			size: 5,
			user: { id: userId, username: "bob", kind: "human" },
		});

		const [row] = await db
			.select()
			.from(uploadsTable)
			.where(eq(uploadsTable.id, upload.id));

		expect(row).toMatchObject({ error: null, ready: true, state: "ready" });
		expect(row?.storageKey).toMatch(/^uploads\/[0-9a-f]{32}$/);
		expect(await storage.size(row?.storageKey ?? "")).toBe(5);
	});

	it("never exposes name_on_disk", async () => {
		const userId = await seedUser(db);
		const upload = await createUpload(db, new MemoryStorage(), {
			name: "external.fa.gz",
			type: "reference",
			userId,
			body: bodyOf("hello"),
		});

		expect(upload).not.toHaveProperty("name_on_disk");
	});

	it("records no row when the request was cancelled", async () => {
		const userId = await seedUser(db);
		const controller = new AbortController();
		controller.abort();

		await expect(
			createUpload(db, new MemoryStorage(), {
				name: "external.fa.gz",
				type: "reference",
				userId,
				body: bodyOf("hello"),
				signal: controller.signal,
			}),
		).rejects.toThrow();

		const rows = await db.select().from(uploadsTable);
		expect(rows).toHaveLength(0);
	});
});

describe("getUploadFile", () => {
	it("returns the file for a ready upload", async () => {
		const userId = await seedUser(db);
		const upload = await seedUpload(userId, {
			name: "external.fa.gz",
			storageKey: "uploads/ready",
		});

		await expect(getUploadFile(db, upload.id)).resolves.toEqual({
			key: "uploads/ready",
			name: "external.fa.gz",
		});
	});

	it("returns null for pending and deleted uploads", async () => {
		const userId = await seedUser(db);
		const pending = await seedUpload(userId, { state: "uploading" });
		const deleted = await seedUpload(userId, { deletedAt: new Date() });

		await expect(getUploadFile(db, pending.id)).resolves.toBeNull();
		await expect(getUploadFile(db, deleted.id)).resolves.toBeNull();
	});
});

describe("findUploads", () => {
	it("gives the kind of the uploader", async () => {
		const serviceId = await seedUser(db, {
			kind: "service",
			username: "service-uploader",
		});
		await seedUpload(serviceId);

		const result = await findUploads(db, { page: 1, perPage: 25 });

		expect(result.items[0]?.user).toEqual({
			id: serviceId,
			username: "service-uploader",
			kind: "service",
		});
	});

	it("returns only ready, undeleted, unclaimed uploads, newest first", async () => {
		const userId = await seedUser(db, { username: "bob" });

		const older = await seedUpload(userId, {
			name: "older.fq.gz",
			createdAt: new Date("2022-01-01T00:00:00Z"),
		});
		const newer = await seedUpload(userId, {
			name: "newer.fq.gz",
			createdAt: new Date("2022-02-01T00:00:00Z"),
		});
		await seedUpload(userId, { name: "pending.fq.gz", state: "uploading" });
		await seedUpload(userId, { name: "deleted.fq.gz", deletedAt: new Date() });
		const held = await seedUpload(userId, { name: "held.fq.gz" });
		await seedPendingRead(held.id);

		const result = await findUploads(db, { page: 1, perPage: 25 });

		expect(result.items.map((upload) => upload.id)).toEqual([
			newer.id,
			older.id,
		]);
		expect(result.foundCount).toBe(2);
		expect(result.totalCount).toBe(2);
		expect(result.items[0]?.user).toEqual({
			id: userId,
			username: "bob",
			kind: "human",
		});
	});

	// A ready row migrated from before these columns existed carries null. The
	// mapper must pass that through rather than substitute an epoch date, which
	// renders as a real instant in 1970 instead of as the absence it is — and
	// which no type check can catch, because `Date` satisfies `Date | null`.
	it("passes a null timestamp through rather than defaulting it", async () => {
		const userId = await seedUser(db);

		await seedUpload(userId, { createdAt: null, uploadedAt: null });

		const result = await findUploads(db, { page: 1, perPage: 25 });

		expect(result.items[0]?.createdAt).toBeNull();
		expect(result.items[0]?.uploadedAt).toBeNull();
	});

	it("filters by type while counting all visible uploads as the total", async () => {
		const userId = await seedUser(db);
		await seedUpload(userId, { type: "reads" });
		await seedUpload(userId, { type: "reference" });

		const result = await findUploads(db, {
			page: 1,
			perPage: 25,
			type: "reference",
		});

		expect(result.items).toHaveLength(1);
		expect(result.items[0]?.type).toBe("reference");
		expect(result.foundCount).toBe(1);
		expect(result.totalCount).toBe(2);
	});

	it("filters by user", async () => {
		const bob = await seedUser(db, { username: "bob" });
		const alice = await seedUser(db, { username: "alice" });
		await seedUpload(bob);
		await seedUpload(alice);

		const result = await findUploads(db, {
			page: 1,
			perPage: 25,
			userId: alice,
		});

		expect(result.items).toHaveLength(1);
		expect(result.items[0]?.user).toEqual({
			id: alice,
			username: "alice",
			kind: "human",
		});
	});

	it("filters by run, counting only its unclaimed uploads", async () => {
		const userId = await seedUser(db);
		const identity = { flowcell: "A1B2C", instrument: "M1", runNumber: 7 };
		const { runId } = await upsertInstrumentAndRun(db, identity, userId);
		await upsertInstrumentAndRun(db, { ...identity, runNumber: 8 }, userId);

		const header = {
			headerFlowcell: "A1B2C",
			headerInstrument: "M1",
			headerLane: 1,
			headerRunNumber: 7,
		};
		const first = await seedUpload(userId, header);
		const second = await seedUpload(userId, header);
		const claimed = await seedUpload(userId, header);
		await seedPendingRead(claimed.id);
		await seedUpload(userId, { ...header, headerRunNumber: 8 });
		await seedUpload(userId);

		const result = await findUploads(db, { page: 1, perPage: 1, runId });

		expect(result.items.map((upload) => upload.run?.id)).toEqual([runId]);
		expect([first.id, second.id]).toContain(result.items[0]?.id);
		expect(result.foundCount).toBe(2);
		expect(result.pageCount).toBe(2);
		expect(result.totalCount).toBe(4);
	});

	it("finds nothing for a run that does not exist", async () => {
		await seedUpload(await seedUser(db));

		const result = await findUploads(db, { page: 1, perPage: 25, runId: 404 });

		expect(result.items).toEqual([]);
		expect(result.foundCount).toBe(0);
	});

	describe("grouping by run", () => {
		/** Detect run `runNumber`, and get the header of an upload from it. */
		async function seedRun(userId: number, runNumber: number) {
			const identity = { flowcell: "A1B2C", instrument: "M1", runNumber };
			const { runId } = await upsertInstrumentAndRun(db, identity, userId);

			return {
				header: {
					headerFlowcell: "A1B2C",
					headerInstrument: "M1",
					headerLane: 1,
					headerRunNumber: runNumber,
				},
				runId,
			};
		}

		// Deleted uploads make the second and third runs tie as the first seen, so
		// the first run is the newest despite its id.
		async function seedRuns() {
			const userId = await seedUser(db);
			const newest = await seedRun(userId, 1);
			const tiedFirst = await seedRun(userId, 2);
			const tiedLast = await seedRun(userId, 3);
			const tied = new Date("2020-01-01T00:00:00Z");

			await seedUpload(userId, {
				...tiedFirst.header,
				createdAt: tied,
				deletedAt: new Date(),
			});
			await seedUpload(userId, {
				...tiedLast.header,
				createdAt: tied,
				deletedAt: new Date(),
			});

			for (const name of ["b", "a", "c"]) {
				await seedUpload(userId, { name: `none_${name}` });
				await seedUpload(userId, { ...tiedFirst.header, name: `two_${name}` });
				await seedUpload(userId, { ...newest.header, name: `one_${name}` });
				await seedUpload(userId, { ...tiedLast.header, name: `three_${name}` });
			}

			return { newest, tiedFirst, tiedLast, userId };
		}

		it("keeps runs together across pages, in the order of the runs list", async () => {
			const { newest, tiedFirst, tiedLast } = await seedRuns();
			const options = {
				groupByRun: true,
				perPage: 5,
				sort: { direction: "ascending", field: "name" },
			} as const;

			const [first, second, third, runList] = await Promise.all([
				findUploads(db, { ...options, page: 1 }),
				findUploads(db, { ...options, page: 2 }),
				findUploads(db, { ...options, page: 3 }),
				findRuns(db, { page: 1, perPage: 25, term: "" }),
			]);

			expect(
				[first, second, third].map(({ items }) =>
					items.map(({ name }) => name),
				),
			).toEqual([
				["one_a", "one_b", "one_c", "three_a", "three_b"],
				["three_c", "two_a", "two_b", "two_c", "none_a"],
				["none_b", "none_c"],
			]);
			expect(runList.items.map(({ id }) => id)).toEqual([
				newest.runId,
				tiedLast.runId,
				tiedFirst.runId,
			]);

			// A run that continues on the next page is repeated with its whole count.
			expect(
				[first, second, third].map(({ runGroups }) =>
					runGroups?.map(({ fileCount, run }) => [run?.id, fileCount]),
				),
			).toEqual([
				[
					[newest.runId, 3],
					[tiedLast.runId, 3],
				],
				[
					[tiedLast.runId, 3],
					[tiedFirst.runId, 3],
					[undefined, 3],
				],
				[[undefined, 3]],
			]);
			expect(first.runGroups?.[0]?.instrument).toMatchObject({ serial: "M1" });
			expect(third.runGroups?.[0]?.instrument).toBeNull();
		});

		it("counts only the files that the list's filters keep", async () => {
			const userId = await seedUser(db);
			const { header, runId } = await seedRun(userId, 1);
			await seedUpload(userId, header);
			await seedUpload(userId, header);
			await seedUpload(userId, { ...header, state: "processing" });
			const claimed = await seedUpload(userId, header);
			await seedPendingRead(claimed.id);
			await seedUpload(await seedUser(db, { username: "bob" }), header);

			const result = await findUploads(db, {
				groupByRun: true,
				page: 1,
				perPage: 1,
				readyOnly: true,
				type: "reads",
				userId,
			});

			expect(result.runGroups).toMatchObject([
				{ fileCount: 2, run: { id: runId } },
			]);
		});

		it("describes the run of a list limited to one", async () => {
			const { tiedFirst } = await seedRuns();

			const result = await findUploads(db, {
				groupByRun: true,
				page: 1,
				perPage: 1,
				runId: tiedFirst.runId,
			});

			expect(result.runGroups).toMatchObject([
				{
					fileCount: 3,
					instrument: { serial: "M1" },
					run: { id: tiedFirst.runId },
				},
			]);
		});

		it("leaves the runs out of an ungrouped list", async () => {
			await seedRuns();

			const result = await findUploads(db, { page: 1, perPage: 25 });

			expect(result.runGroups).toBeNull();
		});
	});

	describe("sorting", () => {
		async function seedSortable() {
			const bob = await seedUser(db, { username: "bob" });
			const alice = await seedUser(db, { username: "alice" });

			await seedUpload(bob, {
				name: "beta.fq.gz",
				size: 30,
				createdAt: new Date("2022-02-01T00:00:00Z"),
			});
			await seedUpload(alice, {
				name: "alpha.fq.gz",
				size: 10,
				createdAt: new Date("2022-03-01T00:00:00Z"),
			});
			await seedUpload(bob, {
				name: "gamma.fq.gz",
				size: 20,
				createdAt: new Date("2022-01-01T00:00:00Z"),
			});
		}

		it.each([
			["name", "ascending", ["alpha.fq.gz", "beta.fq.gz", "gamma.fq.gz"]],
			["name", "descending", ["gamma.fq.gz", "beta.fq.gz", "alpha.fq.gz"]],
			["size", "ascending", ["alpha.fq.gz", "gamma.fq.gz", "beta.fq.gz"]],
			["size", "descending", ["beta.fq.gz", "gamma.fq.gz", "alpha.fq.gz"]],
			["createdAt", "ascending", ["gamma.fq.gz", "beta.fq.gz", "alpha.fq.gz"]],
			["createdAt", "descending", ["alpha.fq.gz", "beta.fq.gz", "gamma.fq.gz"]],
			// alice uploaded only alpha; bob's two files follow, ordered by the id
			// tiebreak rather than left to the planner.
			["user", "ascending", ["alpha.fq.gz", "beta.fq.gz", "gamma.fq.gz"]],
			["user", "descending", ["gamma.fq.gz", "beta.fq.gz", "alpha.fq.gz"]],
		] as const)("orders by %s %s", async (field, direction, expected) => {
			await seedSortable();

			const result = await findUploads(db, {
				page: 1,
				perPage: 25,
				sort: { direction, field },
			});

			expect(result.items.map((upload) => upload.name)).toEqual(expected);
		});

		it("defaults to newest first when no column is given", async () => {
			await seedSortable();

			const result = await findUploads(db, { page: 1, perPage: 25 });

			expect(result.items.map((upload) => upload.name)).toEqual([
				"alpha.fq.gz",
				"beta.fq.gz",
				"gamma.fq.gz",
			]);
		});

		// Offset pagination over a tied ordering can repeat or skip rows between
		// pages, so the primary key breaks every tie.
		it("pages through tied values without repeating or skipping a row", async () => {
			const userId = await seedUser(db);
			const tied = new Date("2022-01-01T00:00:00Z");

			for (const name of ["one", "two", "three", "four"]) {
				await seedUpload(userId, { name, size: 5, createdAt: tied });
			}

			const sort = { direction: "ascending", field: "size" } as const;

			const first = await findUploads(db, { page: 1, perPage: 2, sort });
			const second = await findUploads(db, { page: 2, perPage: 2, sort });

			const ids = [...first.items, ...second.items].map((upload) => upload.id);

			expect(new Set(ids).size).toBe(4);
		});
	});
});

describe("deleteUpload", () => {
	it("deletes the stored file and then the row", async () => {
		const userId = await seedUser(db);
		const storage = new MemoryStorage();
		const upload = await createUpload(db, storage, {
			name: "external.fa.gz",
			type: "reference",
			userId,
			body: bodyOf("hello"),
		});
		const [before] = await db
			.select()
			.from(uploadsTable)
			.where(eq(uploadsTable.id, upload.id));
		const key = before?.storageKey ?? "";

		await deleteUpload(db, storage, testLogger, upload.id);

		const [after] = await db
			.select()
			.from(uploadsTable)
			.where(eq(uploadsTable.id, upload.id));

		expect(after).toBeUndefined();
		await expect(storage.size(key)).rejects.toThrow();
	});

	it("keeps the row and the key when storage refuses the delete", async () => {
		const userId = await seedUser(db);
		const storage = new MemoryStorage();
		const upload = await seedUpload(userId, { storageKey: "uploads/refused" });
		const error = new Error("bucket refused the key");

		vi.spyOn(storage, "delete").mockRejectedValue(error);
		const logged = vi.spyOn(testLogger, "error");

		await deleteUpload(db, storage, testLogger, upload.id);

		const [row] = await db
			.select()
			.from(uploadsTable)
			.where(eq(uploadsTable.id, upload.id));

		expect(row?.deletedAt).not.toBeNull();
		expect(row?.storageKey).toBe("uploads/refused");
		expect(logged).toHaveBeenCalledWith(
			{ uploadId: upload.id, key: "uploads/refused", err: error },
			"deleted upload cleanup failed; the sweep will retry",
		);
	});

	it("keeps the row, without a key, while a subtraction names it", async () => {
		const userId = await seedUser(db);
		const storage = new MemoryStorage();
		const upload = await seedUpload(userId, {
			storageKey: "uploads/host",
			type: "subtraction",
		});
		await storage.write("uploads/host", bodyOf("genome"));
		await seedSubtraction(db, userId, upload.id, "succeeded", true);

		await deleteUpload(db, storage, testLogger, upload.id);

		const [row] = await db
			.select()
			.from(uploadsTable)
			.where(eq(uploadsTable.id, upload.id));

		expect(row).toMatchObject({
			deletedAt: expect.any(Date),
			storageKey: null,
		});
		await expect(storage.size("uploads/host")).rejects.toThrow();
	});

	it("keeps the row, without a key, while a reference names it", async () => {
		const userId = await seedUser(db);
		const storage = new MemoryStorage();
		const upload = await seedUpload(userId, {
			storageKey: "uploads/import",
			type: "reference",
		});
		await storage.write("uploads/import", bodyOf("reference"));
		await seedImport(userId, upload.id, { complete: true });

		await deleteUpload(db, storage, testLogger, upload.id);

		const [row] = await db
			.select()
			.from(uploadsTable)
			.where(eq(uploadsTable.id, upload.id));

		expect(row).toMatchObject({
			deletedAt: expect.any(Date),
			storageKey: null,
		});
		await expect(storage.size("uploads/import")).rejects.toThrow();
	});

	it("throws when the upload is missing or already deleted", async () => {
		const userId = await seedUser(db);
		const deleted = await seedUpload(userId, { deletedAt: new Date() });

		await expect(
			deleteUpload(db, new MemoryStorage(), testLogger, deleted.id),
		).rejects.toBeInstanceOf(UploadNotFoundError);

		await expect(
			deleteUpload(db, new MemoryStorage(), testLogger, 404),
		).rejects.toBeInstanceOf(UploadNotFoundError);
	});

	it("refuses to delete an upload a sample claims", async () => {
		const userId = await seedUser(db);
		const claimed = await seedUpload(userId);
		await seedPendingRead(claimed.id);

		await expect(
			deleteUpload(db, new MemoryStorage(), testLogger, claimed.id),
		).rejects.toBeInstanceOf(UploadReservedError);
	});
});

describe("deleteUpload claims", () => {
	async function tryDelete(uploadId: number, conn: Db = db): Promise<unknown> {
		return deleteUpload(conn, new MemoryStorage(), testLogger, uploadId).then(
			() => "deleted",
			(err) => err,
		);
	}

	it.each(["pending", "running"] as const)(
		"refuses while a %s job creates a subtraction from the upload",
		async (state) => {
			const userId = await seedUser(db);
			const upload = await seedUpload(userId, { type: "subtraction" });
			await seedSubtraction(db, userId, upload.id, "succeeded");
			await seedSubtraction(db, userId, upload.id, state);

			expect(await tryDelete(upload.id)).toBeInstanceOf(UploadReservedError);
		},
	);

	it.each(["succeeded", "failed", "cancelled"] as const)(
		"deletes once the subtraction job has %s",
		async (state) => {
			const userId = await seedUser(db);
			const upload = await seedUpload(userId, { type: "subtraction" });
			await seedSubtraction(db, userId, upload.id, state);

			expect(await tryDelete(upload.id)).toBe("deleted");
		},
	);

	it("ignores a deleted subtraction", async () => {
		const userId = await seedUser(db);
		const upload = await seedUpload(userId, { type: "subtraction" });
		await seedSubtraction(db, userId, upload.id, "pending", true);

		expect(await tryDelete(upload.id)).toBe("deleted");
	});

	it("refuses while a task imports a reference from the upload", async () => {
		const userId = await seedUser(db);
		const upload = await seedUpload(userId, { type: "reference" });
		await seedImport(userId, upload.id, { complete: false });

		expect(await tryDelete(upload.id)).toBeInstanceOf(UploadReservedError);
	});

	it.each([
		{ complete: true },
		{ complete: true, error: "failed" },
		{ complete: false, error: "failed" },
	])("deletes once the import task has ended: %o", async (task) => {
		const userId = await seedUser(db);
		const upload = await seedUpload(userId, { type: "reference" });
		await seedImport(userId, upload.id, task);

		expect(await tryDelete(upload.id)).toBe("deleted");
	});

	/**
	 * Run `second` while the transaction running `first` is open, and commit
	 * `first` only once `second` waits for its lock. Returns what `second` does.
	 */
	async function race<T>(
		first: (tx: DbOrTx) => Promise<void>,
		second: (conn: Db) => Promise<T>,
	): Promise<T> {
		const holder = database.connect();
		const waiter = database.connect();
		const polling = new AbortController();
		onTestFinished(async () => {
			polling.abort();
			await Promise.all([holder.close(), waiter.close()]);
		});
		const waiterPid = await getBackendPid(waiter.db);

		const { pending, waited } = await holder.db.transaction(async (tx) => {
			await first(tx);
			const pending = second(waiter.db);
			const waited = await Promise.race([
				pending.then(() => false),
				waitForLockWait(db, waiterPid, polling.signal).then(() => true),
			]);
			// Wrapped, so the transaction does not wait for the blocked promise.
			return { pending, waited };
		});

		expect(waited).toBe(true);

		return pending;
	}

	it("sees a subtraction claim that commits while it waits", async () => {
		const userId = await seedUser(db);
		const upload = await seedUpload(userId, { type: "subtraction" });

		const result = await race(
			async (tx) => {
				await lockUploadForUse(tx, upload.id, "subtraction");
				await seedSubtraction(tx, userId, upload.id, "pending");
			},
			(conn) => tryDelete(upload.id, conn),
		);

		expect(result).toBeInstanceOf(UploadReservedError);
	});

	it("sees a sample claim that commits while it waits", async () => {
		const userId = await seedUser(db);
		const upload = await seedUpload(userId);

		const result = await race(
			async (tx) => {
				await lockUnclaimedUploads(tx, [upload.id]);
				await seedPendingRead(upload.id, tx);
			},
			(conn) => tryDelete(upload.id, conn),
		);

		expect(result).toBeInstanceOf(UploadReservedError);
	});

	it("stops a subtraction that waits for a delete to commit", async () => {
		const userId = await seedUser(db);
		const upload = await seedUpload(userId, { type: "subtraction" });

		const result = await race(
			async (tx) => {
				await tx
					.update(uploadsTable)
					.set({ deletedAt: new Date() })
					.where(eq(uploadsTable.id, upload.id));
			},
			(conn) =>
				createSubtraction(conn, {
					name: "Arabidopsis",
					nickname: "",
					uploadId: upload.id,
					userId,
				}).catch((err) => err),
		);

		expect(result).toBeInstanceOf(SubtractionUploadNotFoundError);
	});
});

describe("sweepDeletedUploads", () => {
	let notify: ReturnType<typeof vi.fn>;
	let storage: MemoryStorage;

	beforeEach(() => {
		// The fixture's emitter really NOTIFYs, so a published frame would be
		// invisible. Restored in `afterEach` for the rest of the file.
		notify = vi.fn().mockResolvedValue(undefined);
		createEmitter({
			client: { notify } as unknown as PgClient,
			logger: testLogger,
		});

		storage = new MemoryStorage();
	});

	afterEach(() => {
		createEmitter({ client: database.client, logger: testLogger });
	});

	/** Seed a deleted upload, with an object behind its key if it has one. */
	async function seedDeleted(
		userId: number,
		overrides: SeedOverrides = {},
	): Promise<UploadRow> {
		const row = await seedUpload(userId, {
			deletedAt: new Date(),
			...overrides,
		});

		if (row.storageKey) {
			await storage.write(row.storageKey, bodyOf("reads"));
		}

		return row;
	}

	async function seedRead(uploadId: number): Promise<void> {
		await db.insert(sampleReads).values({
			sample: `sample-${uploadId}`,
			name: "reads_1.fq.gz",
			name_on_disk: "reads_1.fq.gz",
			storage_key: `samples/sample-${uploadId}/reads_1.fq.gz`,
			upload: uploadId,
		});
	}

	function sweep(
		onProgress?: (percent: number) => Promise<void>,
		signal?: AbortSignal,
	) {
		return sweepDeletedUploads(db, storage, testLogger, onProgress, signal);
	}

	async function findRow(uploadId: number): Promise<UploadRow | undefined> {
		const [row] = await db
			.select()
			.from(uploadsTable)
			.where(eq(uploadsTable.id, uploadId));

		return row;
	}

	it("deletes the object and the row of a deleted upload nothing references", async () => {
		const userId = await seedUser(db);
		const upload = await seedDeleted(userId);

		await expect(sweep()).resolves.toEqual({ objects: 1, rows: 1 });

		expect(await findRow(upload.id)).toBeUndefined();
		await expect(storage.size(upload.storageKey ?? "")).rejects.toThrow();
	});

	it("deletes a row with no key", async () => {
		const userId = await seedUser(db);
		const keyless = await seedDeleted(userId, { storageKey: null });

		await expect(sweep()).resolves.toEqual({ objects: 0, rows: 1 });

		expect(await findRow(keyless.id)).toBeUndefined();
	});

	it("leaves an upload that is not deleted alone", async () => {
		const userId = await seedUser(db);
		const live = await seedUpload(userId, { storageKey: "uploads/live" });
		await storage.write("uploads/live", bodyOf("reads"));

		await expect(sweep()).resolves.toEqual({ objects: 0, rows: 0 });

		expect(await findRow(live.id)).toMatchObject({
			storageKey: "uploads/live",
		});
		await expect(storage.size("uploads/live")).resolves.toBe(5);
	});

	it("clears the key and keeps the row while something references it", async () => {
		const userId = await seedUser(db);
		const read = await seedDeleted(userId);
		const subtracted = await seedDeleted(userId, { type: "subtraction" });
		const imported = await seedDeleted(userId, { type: "reference" });

		await seedRead(read.id);
		await seedSubtraction(db, userId, subtracted.id, "succeeded", true);
		await seedImport(userId, imported.id, { complete: true });

		await expect(sweep()).resolves.toEqual({ objects: 3, rows: 0 });

		for (const upload of [read, subtracted, imported]) {
			expect(await findRow(upload.id)).toMatchObject({
				name: upload.name,
				deletedAt: expect.any(Date),
				storageKey: null,
			});
			await expect(storage.size(upload.storageKey ?? "")).rejects.toThrow();
		}

		// Nothing is left to do, so a second run selects no row.
		await expect(sweep()).resolves.toEqual({ objects: 0, rows: 0 });
	});

	it("does not fail when the object is already gone", async () => {
		const userId = await seedUser(db);
		const upload = await seedUpload(userId, {
			deletedAt: new Date(),
			storageKey: "uploads/gone",
		});
		await seedRead(upload.id);

		await expect(sweep()).resolves.toEqual({ objects: 1, rows: 0 });

		expect(await findRow(upload.id)).toMatchObject({ storageKey: null });
	});

	it("keeps the key and the row when storage refuses, and retries on the next run", async () => {
		const userId = await seedUser(db);
		const refused = await seedDeleted(userId, {
			storageKey: "uploads/refused",
		});
		const other = await seedDeleted(userId);

		const realDelete = storage.delete.bind(storage);
		const spy = vi.spyOn(storage, "delete").mockImplementation(async (key) => {
			if (key === "uploads/refused") {
				throw new Error("bucket refused the key");
			}
			await realDelete(key);
		});

		await expect(sweep()).resolves.toEqual({ objects: 1, rows: 1 });

		expect(await findRow(refused.id)).toMatchObject({
			deletedAt: expect.any(Date),
			storageKey: "uploads/refused",
		});
		expect(await findRow(other.id)).toBeUndefined();

		spy.mockRestore();

		await expect(sweep()).resolves.toEqual({ objects: 1, rows: 1 });

		expect(await findRow(refused.id)).toBeUndefined();
		await expect(storage.size("uploads/refused")).rejects.toThrow();
	});

	it("works through more rows than one batch holds", async () => {
		const userId = await seedUser(db);

		await db.insert(uploadsTable).values(
			Array.from({ length: 250 }, (_, index) => ({
				deletedAt: new Date(),
				name: `reads-${index}.fq.gz`,
				nameOnDisk: `disk-${index}`,
				storageKey: null,
				state: "uploading" as const,
				type: "reads" as const,
				userId,
			})),
		);

		const progress: number[] = [];

		await expect(
			sweep(async (percent) => {
				progress.push(percent);
			}),
		).resolves.toEqual({ objects: 0, rows: 250 });

		expect(progress).toEqual([40, 80, 100]);
		expect(await db.$count(uploadsTable)).toBe(0);
	});

	it("stops between batches when aborted, and a later run finishes", async () => {
		const userId = await seedUser(db);

		await db.insert(uploadsTable).values(
			Array.from({ length: 150 }, (_, index) => ({
				deletedAt: new Date(),
				name: `reads-${index}.fq.gz`,
				nameOnDisk: `disk-${index}`,
				storageKey: null,
				state: "uploading" as const,
				type: "reads" as const,
				userId,
			})),
		);

		const controller = new AbortController();

		await expect(
			sweep(async () => {
				controller.abort();
			}, controller.signal),
		).rejects.toThrow();

		expect(await db.$count(uploadsTable)).toBe(50);

		await expect(sweep()).resolves.toEqual({ objects: 0, rows: 50 });
	});

	it("reports no progress when there is nothing to sweep", async () => {
		const onProgress = vi.fn().mockResolvedValue(undefined);

		await expect(sweep(onProgress)).resolves.toEqual({ objects: 0, rows: 0 });
		expect(onProgress).not.toHaveBeenCalled();
	});

	it("publishes no uploads frame", async () => {
		await seedDeleted(await seedUser(db));

		await sweep();

		expect(notify).not.toHaveBeenCalled();
	});

	describe("getDeletedUploadSweepReport", () => {
		it("counts what a sweep would delete, and changes nothing", async () => {
			const userId = await seedUser(db);

			// An object and a row.
			await seedDeleted(userId);
			// A row only.
			await seedDeleted(userId, { storageKey: null });
			// An object only.
			const read = await seedDeleted(userId);
			await seedRead(read.id);
			// Neither: finished, or not deleted.
			const done = await seedDeleted(userId, { storageKey: null });
			await seedRead(done.id);
			await seedUpload(userId);

			await expect(getDeletedUploadSweepReport(db)).resolves.toEqual({
				objects: 2,
				rows: 2,
			});

			expect(await db.$count(uploadsTable)).toBe(5);
			await expect(sweep()).resolves.toEqual({ objects: 2, rows: 2 });
		});
	});
});

describe("createPendingUpload", () => {
	it("inserts an unfinished row that no list shows, minting its key", async () => {
		const userId = await seedUser(db, { username: "bob" });

		const { upload, storageKey } = await createPendingUpload(db, {
			name: "reads.fq.gz",
			type: "reads",
			userId,
			expectedSize: 5,
		});

		expect(upload).toMatchObject({
			name: "reads.fq.gz",
			type: "reads",
			state: "uploading",
			user: { id: userId, username: "bob", kind: "human" },
		});
		expect(storageKey).toMatch(/^uploads\/[0-9a-f]{32}$/);

		const [row] = await db
			.select()
			.from(uploadsTable)
			.where(eq(uploadsTable.id, upload.id));
		expect(row).toMatchObject({ ready: false, state: "uploading" });
		expect(row?.storageKey).toBe(storageKey);
		expect(row?.expectedSize).toBe(5);

		const list = await findUploads(db, { page: 1, perPage: 25, type: "reads" });
		expect(list.items).toHaveLength(0);
	});
});

describe("finalizePendingUpload", () => {
	it("records the storage size and queues a task to process the upload", async () => {
		const storage = new MemoryStorage();
		const userId = await seedUser(db);

		const { upload, storageKey } = await createPendingUpload(db, {
			name: "reads.fq.gz",
			type: "reads",
			userId,
			expectedSize: 5,
		});
		await storage.write(storageKey, bodyOf("hello"));

		const finalized = await finalizePendingUpload(
			db,
			storage,
			upload.id,
			userId,
		);

		expect(finalized).toMatchObject({ size: 5, state: "processing" });

		expect(await db.select().from(tasks)).toMatchObject([
			{ type: "process_uploads" },
		]);

		const list = await findUploads(db, { page: 1, perPage: 25, type: "reads" });
		expect(list.items).toHaveLength(1);
	});

	it("rejects a commit whose size differs from the declared size, leaving the row unfinished", async () => {
		const storage = new MemoryStorage();
		const userId = await seedUser(db);

		const { upload, storageKey } = await createPendingUpload(db, {
			name: "reads.fq.gz",
			type: "reads",
			userId,
			expectedSize: 5,
		});
		// A partial block list: fewer bytes land than the client declared at init.
		await storage.write(storageKey, bodyOf("hi"));

		await expect(
			finalizePendingUpload(db, storage, upload.id, userId),
		).rejects.toBeInstanceOf(UploadSizeMismatchError);

		const [row] = await db
			.select()
			.from(uploadsTable)
			.where(eq(uploadsTable.id, upload.id));
		expect(row?.state).toBe("uploading");
	});

	it("throws when the object was never committed, leaving the row unfinished", async () => {
		const userId = await seedUser(db);
		const { upload } = await createPendingUpload(db, {
			name: "reads.fq.gz",
			type: "reads",
			userId,
			expectedSize: 5,
		});

		await expect(
			finalizePendingUpload(db, new MemoryStorage(), upload.id, userId),
		).rejects.toBeInstanceOf(UploadIncompleteError);

		const [row] = await db
			.select()
			.from(uploadsTable)
			.where(eq(uploadsTable.id, upload.id));
		expect(row?.state).toBe("uploading");
	});

	it("does not finalize another user's upload", async () => {
		const storage = new MemoryStorage();
		const owner = await seedUser(db, { username: "owner" });
		const other = await seedUser(db, { username: "other" });

		const { upload, storageKey } = await createPendingUpload(db, {
			name: "reads.fq.gz",
			type: "reads",
			userId: owner,
			expectedSize: 5,
		});
		await storage.write(storageKey, bodyOf("hello"));

		await expect(
			finalizePendingUpload(db, storage, upload.id, other),
		).rejects.toBeInstanceOf(UploadNotFoundError);
	});

	it("is idempotent for an already finalized upload", async () => {
		const storage = new MemoryStorage();
		const userId = await seedUser(db);

		const { upload, storageKey } = await createPendingUpload(db, {
			name: "reads.fq.gz",
			type: "reads",
			userId,
			expectedSize: 5,
		});
		await storage.write(storageKey, bodyOf("hello"));

		await finalizePendingUpload(db, storage, upload.id, userId);
		const again = await finalizePendingUpload(db, storage, upload.id, userId);

		expect(again).toMatchObject({ size: 5, state: "processing" });
		expect(await db.select().from(tasks)).toHaveLength(1);
	});

	it("does not finalize an upload deleted while its object is inspected", async () => {
		const userId = await seedUser(db);
		const storage = new MemoryStorage();
		const { upload, storageKey } = await createPendingUpload(db, {
			name: "reads.fq.gz",
			type: "reads",
			userId,
			expectedSize: 5,
		});
		await storage.write(storageKey, bodyOf("hello"));

		const size = storage.size.bind(storage);
		storage.size = vi.fn(async (key: string): Promise<number> => {
			const result = await size(key);
			await db
				.update(uploadsTable)
				.set({ deletedAt: new Date() })
				.where(eq(uploadsTable.id, upload.id));
			return result;
		});

		await expect(
			finalizePendingUpload(db, storage, upload.id, userId),
		).rejects.toBeInstanceOf(UploadNotFoundError);

		const [row] = await db
			.select()
			.from(uploadsTable)
			.where(eq(uploadsTable.id, upload.id));
		expect(row).toMatchObject({
			state: "uploading",
			deletedAt: expect.any(Date),
		});
	});
});

describe("upload processing", () => {
	async function seedProcessing(overrides: SeedOverrides = {}) {
		return seedUpload(await seedUser(db), {
			state: "processing",
			...overrides,
		});
	}

	it("lists processing and failed uploads unless only ready ones are asked for", async () => {
		const { id: uploadId } = await seedProcessing();

		expect(
			(await findUploads(db, { page: 1, perPage: 25 })).items,
		).toMatchObject([{ id: uploadId, state: "processing" }]);
		expect(
			(await findUploads(db, { page: 1, perPage: 25, readyOnly: true })).items,
		).toEqual([]);
	});

	it.each([
		["processing", {}, "File is still being processed."],
		[
			"failed",
			{ error: "Damaged.", state: "failed" as const },
			"File could not be processed.",
		],
	])("refuses to use a %s upload", async (_, overrides, message) => {
		const { id: uploadId } = await seedProcessing(overrides);

		await expect(lockUnclaimedUploads(db, [uploadId])).rejects.toThrow(message);
		await expect(lockUploadForUse(db, uploadId, "reads")).rejects.toThrow(
			UploadNotReadyError,
		);
	});

	it("does not cancel or reap a processing upload", async () => {
		const { id: uploadId } = await seedProcessing({ createdAt: new Date(0) });
		const { userId } = takeFirstOrThrow(await db.select().from(uploadsTable));
		const storage = new MemoryStorage();

		await expect(
			cancelPendingUpload(db, storage, testLogger, uploadId, userId),
		).rejects.toBeInstanceOf(UploadNotFoundError);
		expect(await reapStaleUploads(db, storage, testLogger, 1)).toEqual({
			deleted: 0,
			found: 0,
		});
	});

	it("queues a task when a failed upload is retried", async () => {
		const { id } = await seedProcessing({ error: "Damaged.", state: "failed" });

		expect(await retryUploadProcessing(db, id)).toMatchObject({
			error: null,
			state: "processing",
		});
		expect(await db.select().from(tasks)).toMatchObject([
			{ type: "process_uploads" },
		]);
	});

	it("does not queue a task when the upload has not failed", async () => {
		const { id } = await seedProcessing();

		await retryUploadProcessing(db, id);

		expect(await db.select().from(tasks)).toHaveLength(0);
	});

	it("does not change the result of an upload that is no longer processing", async () => {
		const { id } = await seedProcessing({ state: "ready" });

		await failUploadProcessing(db, id, "Damaged.");

		expect(await getUpload(db, id)).toMatchObject({
			error: null,
			state: "ready",
		});
	});

	it("requeues processing only while uploads wait and no task is active", async () => {
		expect(await requeueUploadProcessing(db)).toBe(false);

		await seedProcessing();

		expect(await requeueUploadProcessing(db)).toBe(true);
		expect(await requeueUploadProcessing(db)).toBe(false);

		await db.update(tasks).set({ complete: true, error: "Error: crashed" });

		expect(await requeueUploadProcessing(db)).toBe(true);
	});
});

describe("getUpload", () => {
	it("throws for a deleted upload", async () => {
		const upload = await seedUpload(await seedUser(db), {
			deletedAt: new Date(),
		});

		await expect(getUpload(db, upload.id)).rejects.toBeInstanceOf(
			UploadNotFoundError,
		);
	});
});

describe("cancelPendingUpload", () => {
	it("deletes the unfinished row and drops its object", async () => {
		const storage = new MemoryStorage();
		const userId = await seedUser(db);

		const { upload, storageKey } = await createPendingUpload(db, {
			name: "reads.fq.gz",
			type: "reads",
			userId,
			expectedSize: 5,
		});
		await storage.write(storageKey, bodyOf("hello"));

		await cancelPendingUpload(db, storage, testLogger, upload.id, userId);

		const [row] = await db
			.select()
			.from(uploadsTable)
			.where(eq(uploadsTable.id, upload.id));
		expect(row).toBeUndefined();
		await expect(storage.size(storageKey)).rejects.toThrow();
	});

	it("logs a refused object delete without undoing the cancellation", async () => {
		const storage = new MemoryStorage();
		const userId = await seedUser(db);
		const { upload, storageKey } = await createPendingUpload(db, {
			name: "reads.fq.gz",
			type: "reads",
			userId,
			expectedSize: 5,
		});
		const error = new Error("bucket refused the key");

		vi.spyOn(storage, "delete").mockRejectedValue(error);
		const logged = vi.spyOn(testLogger, "error");

		await cancelPendingUpload(db, storage, testLogger, upload.id, userId);

		const [row] = await db
			.select()
			.from(uploadsTable)
			.where(eq(uploadsTable.id, upload.id));

		expect(row?.deletedAt).not.toBeNull();
		expect(row?.storageKey).toBe(storageKey);
		expect(logged).toHaveBeenCalledWith(
			{ uploadId: upload.id, key: storageKey, err: error },
			"deleted upload cleanup failed; the sweep will retry",
		);
	});

	it("does not cancel a finalized upload", async () => {
		const userId = await seedUser(db);
		const storage = new MemoryStorage();
		const ready = await seedUpload(userId, {
			state: "ready",
			storageKey: "uploads/finalized",
		});
		await storage.write("uploads/finalized", bodyOf("hello"));

		await expect(
			cancelPendingUpload(db, storage, testLogger, ready.id, userId),
		).rejects.toBeInstanceOf(UploadNotFoundError);
		expect(await storage.size("uploads/finalized")).toBe(5);
	});

	it("does not cancel another user's upload", async () => {
		const owner = await seedUser(db, { username: "owner" });
		const other = await seedUser(db, { username: "other" });
		const { upload } = await createPendingUpload(db, {
			name: "reads.fq.gz",
			type: "reads",
			userId: owner,
			expectedSize: 5,
		});

		await expect(
			cancelPendingUpload(
				db,
				new MemoryStorage(),
				testLogger,
				upload.id,
				other,
			),
		).rejects.toBeInstanceOf(UploadNotFoundError);
	});
});

describe("reapStaleUploads", () => {
	const WINDOW_SECONDS = 60;

	function secondsAgoDate(seconds: number): Date {
		return new Date(Date.now() - seconds * 1000);
	}

	it("reaps unfinished rows past the cutoff, sparing recent and ready ones", async () => {
		const storage = new MemoryStorage();
		const userId = await seedUser(db);

		const stale = await seedUpload(userId, {
			state: "uploading",
			createdAt: secondsAgoDate(WINDOW_SECONDS * 2),
			storageKey: "uploads/stale",
		});
		await storage.write("uploads/stale", bodyOf("reads"));

		const recent = await seedUpload(userId, {
			state: "uploading",
			createdAt: new Date(),
		});
		const ready = await seedUpload(userId, {
			state: "ready",
			createdAt: secondsAgoDate(WINDOW_SECONDS * 2),
		});

		await expect(
			reapStaleUploads(db, storage, testLogger, WINDOW_SECONDS),
		).resolves.toEqual({ found: 1, deleted: 1 });

		const [staleRow] = await db
			.select()
			.from(uploadsTable)
			.where(eq(uploadsTable.id, stale.id));
		expect(staleRow).toBeUndefined();
		await expect(storage.size("uploads/stale")).rejects.toThrow();

		const [recentRow] = await db
			.select()
			.from(uploadsTable)
			.where(eq(uploadsTable.id, recent.id));
		expect(recentRow?.deletedAt).toBeNull();

		const [readyRow] = await db
			.select()
			.from(uploadsTable)
			.where(eq(uploadsTable.id, ready.id));
		expect(readyRow?.deletedAt).toBeNull();
	});

	it("keeps the row and the key when storage refuses the delete", async () => {
		const storage = new MemoryStorage();
		const userId = await seedUser(db);
		const stale = await seedUpload(userId, {
			state: "uploading",
			createdAt: secondsAgoDate(WINDOW_SECONDS * 2),
			storageKey: "uploads/stale",
		});

		vi.spyOn(storage, "delete").mockRejectedValue(new Error("refused"));

		await expect(
			reapStaleUploads(db, storage, testLogger, WINDOW_SECONDS),
		).resolves.toEqual({ found: 1, deleted: 1 });

		const [row] = await db
			.select()
			.from(uploadsTable)
			.where(eq(uploadsTable.id, stale.id));
		expect(row).toMatchObject({
			deletedAt: expect.any(Date),
			storageKey: "uploads/stale",
		});
	});

	it("leaves an unfinished upload a sample uses alone", async () => {
		const storage = new MemoryStorage();
		const userId = await seedUser(db);
		const createdAt = secondsAgoDate(WINDOW_SECONDS * 2);

		const read = await seedUpload(userId, {
			state: "uploading",
			createdAt,
			storageKey: "uploads/read",
		});
		await storage.write("uploads/read", bodyOf("reads"));

		await db.insert(sampleReads).values({
			sample: "sample-1",
			name: "reads_1.fq.gz",
			name_on_disk: "reads_1.fq.gz",
			storage_key: "samples/sample-1/reads_1.fq.gz",
			upload: read.id,
		});

		await expect(
			reapStaleUploads(db, storage, testLogger, WINDOW_SECONDS),
		).resolves.toEqual({ found: 0, deleted: 0 });
		await expect(storage.size("uploads/read")).resolves.toBe(5);
	});
});

describe("header read side check", () => {
	it("rejects a read side without a parsed header", async () => {
		const userId = await seedUser(db);

		await expect(
			seedUpload(userId, { headerReadSide: 1 }),
		).rejects.toMatchObject({
			cause: { constraint_name: "ck_uploads_header_read_side" },
		});
	});

	it("rejects a read side outside 1 and 2", async () => {
		const userId = await seedUser(db);

		await expect(
			seedUpload(userId, {
				headerFlowcell: "HVXXXBGXX",
				headerInstrument: "M00001",
				headerLane: 1,
				headerReadSide: 3,
				headerRunNumber: 12,
			}),
		).rejects.toMatchObject({
			cause: { constraint_name: "ck_uploads_header_read_side" },
		});
	});

	it("accepts a read side beside a complete header", async () => {
		const userId = await seedUser(db);

		const row = await seedUpload(userId, {
			headerFlowcell: "HVXXXBGXX",
			headerInstrument: "M00001",
			headerLane: 1,
			headerReadSide: 2,
			headerRunNumber: 12,
		});

		expect(row.headerReadSide).toBe(2);
	});
});
