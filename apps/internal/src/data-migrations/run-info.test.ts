import { gzipSync } from "node:zlib";
import { seedUser } from "@virtool/data/auth/test/fixtures";
import type { Db } from "@virtool/data/db/pg";
import { dataMigrations } from "@virtool/data/db/schema/dataMigrations";
import { instruments } from "@virtool/data/db/schema/instruments";
import { runs } from "@virtool/data/db/schema/runs";
import { legacySamples, sampleReads } from "@virtool/data/db/schema/samples";
import { uploads } from "@virtool/data/db/schema/uploads";
import {
	createTestDatabase,
	type TestDatabase,
} from "@virtool/data/db/test/fixtures";
import { upsertInstrumentAndRun } from "@virtool/data/runs/data";
import { createLogger } from "@virtool/logger";
import { MemoryStorage, type StorageBackend } from "@virtool/storage";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { runInfo } from "./bodies/run-info";
import { executeDataMigration } from "./run";

/** A one-record FASTQ file with an Illumina header, from `bzip2 -9`. */
const BZIP2_FASTQ = Buffer.from(
	"QlpoOTFBWSZTWcvImkIAABbeAEIQQAp+cH6jBAAgAEFNpNGoGTT1B5QoAAAyZHtoPpdVW08uEO4BlMhjhDxUcyzSKMTqm14bw2l8geCMw86w1S/F3JFOFCQy8iaQgA==",
	"base64",
);

let database: TestDatabase;
let db: Db;
let storage: StorageBackend;
let userId: number;

beforeAll(async () => {
	database = await createTestDatabase();
	db = database.db;
	userId = await seedUser(db);
}, 60_000);

afterAll(async () => {
	await database.drop();
});

beforeEach(async () => {
	await db.delete(dataMigrations);
	await db.delete(sampleReads);
	await db.delete(legacySamples);
	await db.delete(uploads);
	await db.delete(runs);
	await db.delete(instruments);
	storage = new MemoryStorage();
});

function runBackfill(signal = new AbortController().signal) {
	return executeDataMigration(
		{
			db,
			client: database.client,
			logger: createLogger({ name: "test", level: "silent" }),
			signal,
			storage,
		},
		runInfo,
	);
}

function fastq(runNumber: number, side = 1): Buffer {
	return gzipSync(
		`@M00123:${runNumber}:FLOWCELL:1:1101:15589:1331 ${side}:N:0:TAAG\nACGT\n+\nIIII\n`,
	);
}

async function store(key: string, contents: Uint8Array): Promise<void> {
	await storage.write(
		key,
		(async function* () {
			yield contents;
		})(),
	);
}

async function seedUpload(
	contents: Uint8Array | null,
	overrides: Partial<typeof uploads.$inferInsert> = {},
): Promise<number> {
	const storageKey = `uploads/${crypto.randomUUID()}`;
	const [row] = await db
		.insert(uploads)
		.values({
			ready: true,
			state: "ready",
			storageKey,
			type: "reads",
			userId,
			...overrides,
		})
		.returning({ id: uploads.id });

	if (!row) {
		throw new Error("upload not seeded");
	}

	if (contents) {
		await store(storageKey, contents);
	}

	return row.id;
}

/** Seed a sample with one read for each entry. `null` contents store no file. */
async function seedSample(
	reads: { contents: Uint8Array | null; upload?: number; pending?: boolean }[],
	runId: number | null = null,
): Promise<number> {
	const [row] = await db
		.insert(legacySamples)
		.values({
			created_at: new Date(),
			library_type: "normal",
			name: crypto.randomUUID(),
			run_id: runId,
			user_id: userId,
		})
		.returning({ id: legacySamples.id });

	if (!row) {
		throw new Error("sample not seeded");
	}

	for (const [index, { contents, pending, upload }] of reads.entries()) {
		const name = `reads_${index + 1}.fq.gz`;
		const key = `samples/${row.id}/${name}`;

		await db.insert(sampleReads).values({
			name,
			name_on_disk: name,
			sample: String(row.id),
			sample_id: row.id,
			storage_key: pending ? null : key,
			upload,
		});

		if (contents) {
			await store(key, contents);
		}
	}

	return row.id;
}

async function getRunNumber(sampleId: number): Promise<number | null> {
	const [row] = await db
		.select({ runNumber: runs.runNumber })
		.from(legacySamples)
		.leftJoin(runs, eq(runs.id, legacySamples.run_id))
		.where(eq(legacySamples.id, sampleId));

	return row?.runNumber ?? null;
}

async function getUpload(id: number) {
	const [row] = await db.select().from(uploads).where(eq(uploads.id, id));
	return row;
}

it("sets the run of a finished sample and the headers of its uploads", async () => {
	const deleted = { deletedAt: new Date() };
	const first = await seedUpload(null, deleted);
	const second = await seedUpload(null, deleted);
	const linked = await seedSample([
		{ contents: fastq(42, 1), upload: first },
		{ contents: fastq(42, 2), upload: second },
	]);
	const unlinked = await seedSample([{ contents: fastq(42) }]);

	expect(await runBackfill()).toMatchObject({ error: null, status: "passed" });

	expect(await getRunNumber(linked)).toBe(42);
	expect(await getRunNumber(unlinked)).toBe(42);
	expect(await getUpload(first)).toMatchObject({
		headerFlowcell: "FLOWCELL",
		headerInstrument: "M00123",
		headerLane: 1,
		headerReadSide: 1,
		headerRunNumber: 42,
	});
	expect(await getUpload(second)).toMatchObject({ headerReadSide: 2 });
	expect(await db.select().from(instruments)).toMatchObject([
		{ model: "MiSeq", name: "M00123", serial: "M00123" },
	]);
	expect(await db.select().from(runs)).toMatchObject([
		{ name: "M00123_42_FLOWCELL", origin: "detected", userId },
	]);
});

it("records the header of an unused upload, and of no other kind", async () => {
	const unused = await seedUpload(fastq(42));
	const others = await Promise.all([
		seedUpload(fastq(42), { deletedAt: new Date() }),
		seedUpload(fastq(42), { type: "subtraction" }),
		seedUpload(fastq(42), { ready: false, state: "uploading" }),
		seedUpload(gzipSync("@read1\nACGT\n+\nIIII\n")),
	]);

	expect(await runBackfill()).toMatchObject({ status: "passed" });

	expect(await getUpload(unused)).toMatchObject({ headerRunNumber: 42 });
	for (const id of others) {
		expect(await getUpload(id)).toMatchObject({ headerInstrument: null });
	}
	expect(await db.select().from(runs)).toHaveLength(1);
});

it("reads plain text and bzip2 files", async () => {
	const text = await seedUpload(
		Buffer.from("@M00123:42:FLOWCELL:1:1101:1:1 1:N:0:TAAG\nACGT\n+\nIIII\n"),
	);
	const bzip2 = await seedUpload(BZIP2_FASTQ);

	await runBackfill();

	expect(await getUpload(text)).toMatchObject({ headerRunNumber: 42 });
	expect(await getUpload(bzip2)).toMatchObject({
		headerFlowcell: "000000000-ABCDE",
		headerReadSide: 2,
	});
});

it("sets the run of an unfinished sample from its upload", async () => {
	const upload = await seedUpload(fastq(42));
	const sample = await seedSample([{ contents: null, pending: true, upload }]);

	await runBackfill();

	expect(await getRunNumber(sample)).toBe(42);
});

it("leaves the run null when the reads do not share one", async () => {
	const samples = await Promise.all([
		seedSample([{ contents: fastq(42) }, { contents: fastq(43) }]),
		seedSample([
			{ contents: fastq(42) },
			{ contents: gzipSync("@read1\nACGT\n+\nIIII\n") },
		]),
		seedSample([{ contents: Buffer.from([0x1f, 0x8b, 0xff, 0xff, 0xff]) }]),
		seedSample([{ contents: null }]),
		seedSample([]),
	]);

	expect(await runBackfill()).toMatchObject({ error: null, status: "passed" });

	for (const sample of samples) {
		expect(await getRunNumber(sample)).toBeNull();
	}
});

it("keeps a run and header that are already set", async () => {
	const { runId } = await upsertInstrumentAndRun(
		db,
		{ flowcell: "OTHER", instrument: "M00999", runNumber: 7 },
		userId,
	);
	const sample = await seedSample([{ contents: fastq(42) }], runId);
	const upload = await seedUpload(fastq(42), {
		headerFlowcell: "OTHER",
		headerInstrument: "M00999",
		headerLane: 3,
		headerRunNumber: 7,
	});

	await runBackfill();

	expect(await getRunNumber(sample)).toBe(7);
	expect(await getUpload(upload)).toMatchObject({
		headerLane: 3,
		headerRunNumber: 7,
	});
});

it("continues after an interruption without repeating finished batches", async () => {
	await seedUpload(fastq(42));
	const sample = await seedSample([{ contents: fastq(43) }]);
	const controller = new AbortController();
	const read = storage.read.bind(storage);
	const keys: string[] = [];

	storage.read = (key) => {
		keys.push(key);
		if (key.startsWith("samples/") && !controller.signal.aborted) {
			controller.abort();
			throw new Error("storage is down");
		}
		return read(key);
	};

	expect(await runBackfill(controller.signal)).toMatchObject({
		status: "errored",
	});
	expect(await getRunNumber(sample)).toBeNull();

	expect(await runBackfill()).toMatchObject({ attempts: 2, status: "passed" });
	expect(await getRunNumber(sample)).toBe(43);
	expect(keys.filter((key) => key.startsWith("uploads/"))).toHaveLength(1);
});

it("stops a stalled read when the migration is interrupted", async () => {
	await seedUpload(fastq(42));
	const controller = new AbortController();

	storage.read = async function* (_key, options) {
		setImmediate(() => controller.abort());
		await new Promise((_, reject) => {
			options?.signal?.addEventListener("abort", reject);
		});
	};

	expect(await runBackfill(controller.signal)).toMatchObject({
		status: "errored",
	});
});
