import type { JobState, UploadType } from "@virtool/contracts";
import { MemoryStorage } from "@virtool/storage";
import { eq, sql } from "drizzle-orm";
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
import { jobs } from "../db/schema/jobs";
import { legacyReferences } from "../db/schema/references";
import { sampleReads, sampleUploads } from "../db/schema/samples";
import { subtractions } from "../db/schema/subtractions";
import { tasks } from "../db/schema/tasks";
import { type UploadRow, uploads as uploadsTable } from "../db/schema/uploads";
import { users } from "../db/schema/users";
import { createTestDatabase, type TestDatabase } from "../db/test/fixtures";
import { createEmitter } from "../events/emit";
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
	finalizePendingUpload,
	findUploads,
	getUploadFile,
	lockUploadForUse,
	reapUploads,
	reserveUploads,
	UploadIncompleteError,
	UploadNotFoundError,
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
	await db.delete(sampleUploads);
	await db.delete(subtractions);
	await db.delete(legacyReferences);
	await db.delete(jobs);
	await db.delete(tasks);
	await db.delete(uploadsTable);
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
			ready: true,
			removed: false,
			reserved: false,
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

describe("uploads table", () => {
	// A later release inserts rows without the legacy flags.
	it("defaults reserved and removed to false", async () => {
		const userId = await seedUser(db);

		const [row] = await db.execute<{ removed: boolean; reserved: boolean }>(
			sql`insert into uploads (ready, user_id) values (true, ${userId}) returning removed, reserved`,
		);

		expect(row).toEqual({ removed: false, reserved: false });
	});
});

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
			ready: true,
			removed: false,
			reserved: false,
			size: 5,
			user: { id: userId, username: "bob", kind: "human" },
		});

		const [row] = await db
			.select()
			.from(uploadsTable)
			.where(eq(uploadsTable.id, upload.id));

		expect(row?.ready).toBe(true);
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
		const pending = await seedUpload(userId, { ready: false });
		const removed = await seedUpload(userId, { removed: true });
		const deleted = await seedUpload(userId, { deletedAt: new Date() });

		await expect(getUploadFile(db, pending.id)).resolves.toBeNull();
		await expect(getUploadFile(db, removed.id)).resolves.toBeNull();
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

		const result = await findUploads(db, undefined, 1, 25);

		expect(result.items[0]?.user).toEqual({
			id: serviceId,
			username: "service-uploader",
			kind: "service",
		});
	});

	it("returns only ready, un-removed, unclaimed uploads, newest first", async () => {
		const userId = await seedUser(db, { username: "bob" });

		const older = await seedUpload(userId, {
			name: "older.fq.gz",
			createdAt: new Date("2022-01-01T00:00:00Z"),
		});
		const newer = await seedUpload(userId, {
			name: "newer.fq.gz",
			createdAt: new Date("2022-02-01T00:00:00Z"),
		});
		await seedUpload(userId, { name: "pending.fq.gz", ready: false });
		await seedUpload(userId, { name: "gone.fq.gz", removed: true });
		await seedUpload(userId, { name: "deleted.fq.gz", deletedAt: new Date() });
		const held = await seedUpload(userId, { name: "held.fq.gz" });
		await db
			.insert(sampleUploads)
			.values({ sample: "sample-1", upload_id: held.id, index: 0 });

		const result = await findUploads(db, undefined, 1, 25);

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

		const result = await findUploads(db, undefined, 1, 25);

		expect(result.items[0]?.createdAt).toBeNull();
		expect(result.items[0]?.uploadedAt).toBeNull();
	});

	it("filters by type while counting all visible uploads as the total", async () => {
		const userId = await seedUser(db);
		await seedUpload(userId, { type: "reads" });
		await seedUpload(userId, { type: "reference" });

		const result = await findUploads(db, "reference" as UploadType, 1, 25);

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

		const result = await findUploads(db, undefined, 1, 25, alice);

		expect(result.items).toHaveLength(1);
		expect(result.items[0]?.user).toEqual({
			id: alice,
			username: "alice",
			kind: "human",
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

			const result = await findUploads(db, undefined, 1, 25, undefined, {
				direction,
				field,
			});

			expect(result.items.map((upload) => upload.name)).toEqual(expected);
		});

		it("defaults to newest first when no column is given", async () => {
			await seedSortable();

			const result = await findUploads(db, undefined, 1, 25);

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

			const first = await findUploads(db, undefined, 1, 2, undefined, sort);
			const second = await findUploads(db, undefined, 2, 2, undefined, sort);

			const ids = [...first.items, ...second.items].map((upload) => upload.id);

			expect(new Set(ids).size).toBe(4);
		});
	});
});

describe("deleteUpload", () => {
	it("soft-deletes the row and removes the stored file", async () => {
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

		expect(after?.removed).toBe(true);
		expect(after?.removedAt).not.toBeNull();
		expect(after?.deletedAt).toEqual(after?.removedAt);
		await expect(storage.size(key)).rejects.toThrow();
	});

	it("logs a refused object delete without undoing the soft delete", async () => {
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

		expect(row?.removed).toBe(true);
		expect(row?.storageKey).toBe("uploads/refused");
		expect(logged).toHaveBeenCalledWith(
			{ uploadId: upload.id, key: "uploads/refused", err: error },
			"removed upload cleanup failed; file orphaned",
		);
	});

	it("throws when the upload is missing or already deleted", async () => {
		const userId = await seedUser(db);
		const removed = await seedUpload(userId, { removed: true });
		const deleted = await seedUpload(userId, { deletedAt: new Date() });

		await expect(
			deleteUpload(db, new MemoryStorage(), testLogger, deleted.id),
		).rejects.toBeInstanceOf(UploadNotFoundError);

		await expect(
			deleteUpload(db, new MemoryStorage(), testLogger, 404),
		).rejects.toBeInstanceOf(UploadNotFoundError);
		await expect(
			deleteUpload(db, new MemoryStorage(), testLogger, removed.id),
		).rejects.toBeInstanceOf(UploadNotFoundError);
	});

	it("refuses to delete an upload a sample claims", async () => {
		const userId = await seedUser(db);
		const claimed = await seedUpload(userId);
		await db
			.insert(sampleUploads)
			.values({ sample: "sample-1", upload_id: claimed.id, index: 0 });

		await expect(
			deleteUpload(db, new MemoryStorage(), testLogger, claimed.id),
		).rejects.toBeInstanceOf(UploadReservedError);
	});

	// The previous version sets `reserved` and the claim together, so a row
	// with only the flag is one the audit has already removed.
	it("deletes a reserved upload that no sample claims", async () => {
		const userId = await seedUser(db);
		const reserved = await seedUpload(userId, { reserved: true });

		await deleteUpload(db, new MemoryStorage(), testLogger, reserved.id);

		const [row] = await db
			.select({ removed: uploadsTable.removed })
			.from(uploadsTable)
			.where(eq(uploadsTable.id, reserved.id));

		expect(row?.removed).toBe(true);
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
				await reserveUploads(tx, [upload.id]);
				await tx
					.insert(sampleUploads)
					.values({ sample: "sample-1", upload_id: upload.id, index: 0 });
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
					.set({ deletedAt: new Date(), removed: true })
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

describe("reapUploads (orphaned)", () => {
	// A minute-wide window rather than production's window of days, which is what
	// the age being an argument buys.
	const WINDOW_SECONDS = 60;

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

	function secondsAgoDate(seconds: number): Date {
		return new Date(Date.now() - seconds * 1000);
	}

	/** Seed an upload with an object behind it, and return the row and its key. */
	async function seedStored(
		userId: number,
		overrides: SeedOverrides = {},
	): Promise<UploadRow> {
		const row = await seedUpload(userId, {
			createdAt: secondsAgoDate(WINDOW_SECONDS * 2),
			reserved: true,
			...overrides,
		});

		if (row.storageKey) {
			await storage.write(row.storageKey, bodyOf("reads"));
		}

		return row;
	}

	function reap(
		onProgress?: (percent: number) => Promise<void>,
		backend: MemoryStorage = storage,
	) {
		return reapUploads(
			db,
			backend,
			testLogger,
			"orphaned",
			WINDOW_SECONDS,
			onProgress,
		);
	}

	async function readRow(uploadId: number): Promise<UploadRow> {
		const [row] = await db
			.select()
			.from(uploadsTable)
			.where(eq(uploadsTable.id, uploadId));

		if (row === undefined) {
			throw new Error(`no upload row with id ${uploadId}`);
		}

		return row;
	}

	it("releases, soft-deletes and removes the object of a genuine orphan", async () => {
		const userId = await seedUser(db);
		const orphan = await seedStored(userId);
		const key = orphan.storageKey ?? "";

		await expect(reap()).resolves.toEqual({ found: 1, deleted: 1 });

		const after = await readRow(orphan.id);

		expect(after.removed).toBe(true);
		expect(after.reserved).toBe(false);
		expect(after.removedAt).not.toBeNull();
		expect(after.deletedAt).toEqual(after.removedAt);
		await expect(storage.size(key)).rejects.toThrow();
	});

	it("leaves a reservation younger than the window alone", async () => {
		const userId = await seedUser(db);
		const fresh = await seedStored(userId, { createdAt: secondsAgoDate(5) });

		await expect(reap()).resolves.toEqual({ found: 0, deleted: 0 });
		expect((await readRow(fresh.id)).removed).toBe(false);
	});

	it("leaves an unreserved upload alone", async () => {
		const userId = await seedUser(db);
		const unreserved = await seedStored(userId, { reserved: false });

		await expect(reap()).resolves.toEqual({ found: 0, deleted: 0 });
		expect((await readRow(unreserved.id)).removed).toBe(false);
	});

	it("leaves an already-removed upload alone", async () => {
		const userId = await seedUser(db);
		const removed = await seedStored(userId, { removed: true });
		const key = removed.storageKey ?? "";

		await expect(reap()).resolves.toEqual({ found: 0, deleted: 0 });
		await expect(storage.size(key)).resolves.toBeGreaterThan(0);
	});

	it("leaves an upload deleted only by deleted_at alone", async () => {
		const userId = await seedUser(db);
		const deleted = await seedStored(userId, { deletedAt: new Date() });
		const key = deleted.storageKey ?? "";

		await expect(reap()).resolves.toEqual({ found: 0, deleted: 0 });
		await expect(storage.size(key)).resolves.toBeGreaterThan(0);
	});

	it("leaves an upload a sample_reads row references alone", async () => {
		const userId = await seedUser(db);
		const linked = await seedStored(userId);

		await db.insert(sampleReads).values({
			sample: "sample-1",
			name: "reads_1.fq.gz",
			name_on_disk: "reads_1.fq.gz",
			storage_key: "samples/sample-1/reads_1.fq.gz",
			upload: linked.id,
		});

		await expect(reap()).resolves.toEqual({ found: 0, deleted: 0 });
		expect((await readRow(linked.id)).removed).toBe(false);
	});

	/* A running sample has a `sample_uploads` row and no `sample_reads` row, which
	   are only written at finalize. Reaping one deletes the reads the job is
	   working from, and the cutoff is no defence: it is the age of the upload, so
	   an upload reserved straight out of a user's list can be older than the
	   window on the day the sample is created. */
	it("leaves an upload a running sample reserved alone", async () => {
		const userId = await seedUser(db);
		const running = await seedStored(userId);
		const key = running.storageKey ?? "";

		await db.insert(sampleUploads).values({
			sample: "sample-1",
			upload_id: running.id,
			index: 0,
		});

		await expect(reap()).resolves.toEqual({ found: 0, deleted: 0 });

		const after = await readRow(running.id);

		expect(after.removed).toBe(false);
		expect(after.reserved).toBe(true);
		await expect(storage.size(key)).resolves.toBeGreaterThan(0);
	});

	// `deleteSample` clears the link row in the transaction that releases the
	// reservation, so a reservation no `sample_uploads` row names is the orphan.
	it("reaps a reservation once its sample_uploads row is gone", async () => {
		const userId = await seedUser(db);
		const orphan = await seedStored(userId);

		await db.insert(sampleUploads).values({
			sample: "sample-1",
			upload_id: orphan.id,
			index: 0,
		});

		await expect(reap()).resolves.toEqual({ found: 0, deleted: 0 });

		await db
			.delete(sampleUploads)
			.where(eq(sampleUploads.upload_id, orphan.id));

		await expect(reap()).resolves.toEqual({ found: 1, deleted: 1 });
		expect((await readRow(orphan.id)).removed).toBe(true);
	});

	it("splits uploads either side of the window boundary", async () => {
		const userId = await seedUser(db);
		const outside = await seedStored(userId, {
			createdAt: secondsAgoDate(WINDOW_SECONDS + 30),
		});
		const inside = await seedStored(userId, {
			createdAt: secondsAgoDate(WINDOW_SECONDS - 30),
		});

		await expect(reap()).resolves.toEqual({ found: 1, deleted: 1 });

		expect((await readRow(outside.id)).removed).toBe(true);
		expect((await readRow(inside.id)).removed).toBe(false);
	});

	// The regression this guards: a release-then-loop leaves the rest
	// `reserved = false, removed = false`, which no later sweep matches.
	it("soft-deletes an upload whose object refuses to delete, and continues", async () => {
		const userId = await seedUser(db);
		const first = await seedStored(userId);
		const failing = await seedStored(userId);
		const last = await seedStored(userId);

		const failingKey = failing.storageKey ?? "";
		const remove = storage.delete.bind(storage);

		vi.spyOn(storage, "delete").mockImplementation(async (key: string) => {
			if (key === failingKey) {
				throw new Error("bucket refused the key");
			}

			await remove(key);
		});

		await expect(reap()).resolves.toEqual({ found: 3, deleted: 3 });

		for (const id of [first.id, failing.id, last.id]) {
			const row = await readRow(id);

			expect(row.removed).toBe(true);
			expect(row.reserved).toBe(false);
		}

		// The row survives, so the key naming the leaked object is still recorded.
		expect((await readRow(failing.id)).storageKey).toBe(failingKey);
		await expect(reap()).resolves.toEqual({ found: 0, deleted: 0 });
	});

	it("is idempotent across runs", async () => {
		const userId = await seedUser(db);
		const orphan = await seedStored(userId);

		await reap();
		const first = await readRow(orphan.id);

		await expect(reap()).resolves.toEqual({ found: 0, deleted: 0 });

		const second = await readRow(orphan.id);

		expect(second.removedAt).toEqual(first.removedAt);
		expect(second.removed).toBe(true);
	});

	it("reports no progress and returns zero when nothing is orphaned", async () => {
		const onProgress = vi.fn().mockResolvedValue(undefined);

		await expect(reap(onProgress)).resolves.toEqual({ found: 0, deleted: 0 });
		expect(onProgress).not.toHaveBeenCalled();
	});

	it("reports progress across the delete loop, ending at 100", async () => {
		const userId = await seedUser(db);

		for (let index = 0; index < 4; index++) {
			await seedStored(userId);
		}

		const reported: number[] = [];

		await reap(async (percent) => {
			reported.push(percent);
		});

		expect(reported).toEqual([25, 50, 75, 100]);
	});

	it("soft-deletes an upload with no storage_key without touching storage", async () => {
		const userId = await seedUser(db);
		const keyless = await seedStored(userId, { storageKey: null });

		const remove = vi.spyOn(storage, "delete");

		await expect(reap()).resolves.toEqual({ found: 1, deleted: 1 });

		expect(remove).not.toHaveBeenCalled();
		expect((await readRow(keyless.id)).removed).toBe(true);
	});

	it("publishes no uploads frame", async () => {
		const userId = await seedUser(db);
		await seedStored(userId);

		await expect(reap()).resolves.toEqual({ found: 1, deleted: 1 });
		expect(notify).not.toHaveBeenCalled();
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
			ready: false,
			removed: false,
			reserved: false,
			user: { id: userId, username: "bob", kind: "human" },
		});
		expect(storageKey).toMatch(/^uploads\/[0-9a-f]{32}$/);

		const [row] = await db
			.select()
			.from(uploadsTable)
			.where(eq(uploadsTable.id, upload.id));
		expect(row?.ready).toBe(false);
		expect(row?.storageKey).toBe(storageKey);
		expect(row?.expectedSize).toBe(5);

		const list = await findUploads(db, "reads", 1, 25);
		expect(list.items).toHaveLength(0);
	});
});

describe("finalizePendingUpload", () => {
	it("records the storage size and marks the row ready", async () => {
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

		expect(finalized).toMatchObject({ ready: true, size: 5 });

		const list = await findUploads(db, "reads", 1, 25);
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
		expect(row?.ready).toBe(false);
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
		expect(row?.ready).toBe(false);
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

		expect(again).toMatchObject({ ready: true, size: 5 });
	});

	it("does not finalize an upload removed while its object is inspected", async () => {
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
				.set({ removed: true, removedAt: new Date() })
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
		expect(row).toMatchObject({ ready: false, removed: true });
	});
});

describe("cancelPendingUpload", () => {
	it("soft-deletes the unfinished row and drops its object", async () => {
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
		expect(row?.removed).toBe(true);
		expect(row?.deletedAt).toEqual(row?.removedAt);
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

		expect(row?.removed).toBe(true);
		expect(row?.storageKey).toBe(storageKey);
		expect(logged).toHaveBeenCalledWith(
			{ uploadId: upload.id, key: storageKey, err: error },
			"cancelled upload cleanup failed; file orphaned",
		);
	});

	it("does not cancel a finalized upload", async () => {
		const userId = await seedUser(db);
		const storage = new MemoryStorage();
		const ready = await seedUpload(userId, {
			ready: true,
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

describe("reapUploads (stale)", () => {
	const WINDOW_SECONDS = 60;

	function secondsAgoDate(seconds: number): Date {
		return new Date(Date.now() - seconds * 1000);
	}

	it("reaps unfinished rows past the cutoff, sparing recent and ready ones", async () => {
		const storage = new MemoryStorage();
		const userId = await seedUser(db);

		const stale = await seedUpload(userId, {
			ready: false,
			createdAt: secondsAgoDate(WINDOW_SECONDS * 2),
			storageKey: "uploads/stale",
		});
		await storage.write("uploads/stale", bodyOf("reads"));

		const recent = await seedUpload(userId, {
			ready: false,
			createdAt: new Date(),
		});
		const ready = await seedUpload(userId, {
			ready: true,
			createdAt: secondsAgoDate(WINDOW_SECONDS * 2),
		});

		await expect(
			reapUploads(db, storage, testLogger, "stale", WINDOW_SECONDS),
		).resolves.toEqual({ found: 1, deleted: 1 });

		const [staleRow] = await db
			.select()
			.from(uploadsTable)
			.where(eq(uploadsTable.id, stale.id));
		expect(staleRow?.removed).toBe(true);
		await expect(storage.size("uploads/stale")).rejects.toThrow();

		const [recentRow] = await db
			.select()
			.from(uploadsTable)
			.where(eq(uploadsTable.id, recent.id));
		expect(recentRow?.removed).toBe(false);

		const [readyRow] = await db
			.select()
			.from(uploadsTable)
			.where(eq(uploadsTable.id, ready.id));
		expect(readyRow?.removed).toBe(false);
	});

	it("leaves an unfinished upload a sample uses alone", async () => {
		const storage = new MemoryStorage();
		const userId = await seedUser(db);
		const createdAt = secondsAgoDate(WINDOW_SECONDS * 2);

		const read = await seedUpload(userId, {
			ready: false,
			createdAt,
			storageKey: "uploads/read",
		});
		const claimed = await seedUpload(userId, {
			ready: false,
			createdAt,
			storageKey: "uploads/claimed",
		});
		await Promise.all([
			storage.write("uploads/read", bodyOf("reads")),
			storage.write("uploads/claimed", bodyOf("reads")),
		]);

		await db.insert(sampleReads).values({
			sample: "sample-1",
			name: "reads_1.fq.gz",
			name_on_disk: "reads_1.fq.gz",
			storage_key: "samples/sample-1/reads_1.fq.gz",
			upload: read.id,
		});
		await db.insert(sampleUploads).values({
			sample: "sample-2",
			upload_id: claimed.id,
			index: 0,
		});

		await expect(
			reapUploads(db, storage, testLogger, "stale", WINDOW_SECONDS),
		).resolves.toEqual({ found: 0, deleted: 0 });
		await expect(storage.size("uploads/read")).resolves.toBe(5);
		await expect(storage.size("uploads/claimed")).resolves.toBe(5);
	});
});
