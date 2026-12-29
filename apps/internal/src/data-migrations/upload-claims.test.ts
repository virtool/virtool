import { seedUser } from "@virtool/data/auth/test/fixtures";
import type { Db } from "@virtool/data/db/pg";
import { dataMigrations } from "@virtool/data/db/schema/dataMigrations";
import { sampleReads } from "@virtool/data/db/schema/samples";
import { users } from "@virtool/data/db/schema/users";
import {
	createTestDatabase,
	type TestDatabase,
} from "@virtool/data/db/test/fixtures";
import { createLogger } from "@virtool/logger";
import { MemoryStorage } from "@virtool/storage";
import { asc, eq, isNotNull } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { uploadClaims } from "./bodies/upload-claims";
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
}, 60_000);

afterAll(async () => {
	await database.drop();
});

beforeEach(async () => {
	await db.delete(dataMigrations);
	await db.delete(sampleReads);
	await db.delete(sampleUploads);
	await db.delete(uploads);
	await db.delete(users);
	userId = await seedUser(db);
});

function runAudit() {
	return executeDataMigration(
		{
			db,
			client: database.client,
			logger: createLogger({ name: "test", level: "silent" }),
			signal: new AbortController().signal,
			storage: new MemoryStorage(),
		},
		uploadClaims,
	);
}

async function seedUpload(name: string, reserved: boolean): Promise<number> {
	const [row] = await db
		.insert(uploads)
		.values({
			createdAt: new Date(),
			name,
			nameOnDisk: `disk-${name}`,
			ready: true,
			removed: false,
			reserved,
			size: 10,
			storageKey: `uploads/${name}`,
			type: "reads",
			userId,
		})
		.returning({ id: uploads.id });

	if (!row) {
		throw new Error("upload not seeded");
	}

	return row.id;
}

async function readRemoved() {
	return db
		.select({
			name: uploads.name,
			removed: uploads.removed,
			deleted: isNotNull(uploads.deletedAt),
		})
		.from(uploads)
		.orderBy(asc(uploads.name));
}

it("removes reserved uploads that no sample claims", async () => {
	const claimed = await seedUpload("claimed", true);
	const consumed = await seedUpload("consumed", true);
	await seedUpload("abandoned", true);
	await seedUpload("free", false);

	await db
		.insert(sampleUploads)
		.values({ sample: "sample-1", upload_id: claimed, index: 0 });
	await db.insert(sampleReads).values({
		sample: "sample-2",
		name: "reads_1.fq.gz",
		name_on_disk: "reads_1.fq.gz",
		storage_key: "samples/sample-2/reads_1.fq.gz",
		upload: consumed,
	});

	const finished = await runAudit();

	expect(finished.error).toBeNull();
	expect(finished).toMatchObject({
		status: "passed",
		summary: { abandonedUploadsRemoved: 1, consumedUploadsRemoved: 1 },
	});
	expect(await readRemoved()).toEqual([
		{ name: "abandoned", removed: true, deleted: true },
		{ name: "claimed", removed: false, deleted: false },
		{ name: "consumed", removed: true, deleted: true },
		{ name: "free", removed: false, deleted: false },
	]);
});

it("skips an upload already deleted by deleted_at alone", async () => {
	const deleted = await seedUpload("deleted", true);
	await db
		.update(uploads)
		.set({ deletedAt: new Date() })
		.where(eq(uploads.id, deleted));

	expect(await runAudit()).toMatchObject({
		status: "passed",
		summary: { abandonedUploadsRemoved: 0, consumedUploadsRemoved: 0 },
	});
	expect(await readRemoved()).toEqual([
		{ name: "deleted", removed: false, deleted: true },
	]);
});

it("removes nothing again on a second run", async () => {
	await seedUpload("abandoned", true);

	await runAudit();
	await db.delete(dataMigrations);

	expect(await runAudit()).toMatchObject({
		status: "passed",
		summary: { abandonedUploadsRemoved: 0, consumedUploadsRemoved: 0 },
	});
});
