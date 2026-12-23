import { CLIENT_ERROR_NAME } from "@virtool/contracts";
import type { Db } from "@virtool/data/db/pg";
import { takeFirstOrThrow } from "@virtool/data/db/rows";
import { authSessions } from "@virtool/data/db/schema/auth";
import { instruments } from "@virtool/data/db/schema/instruments";
import { jobs } from "@virtool/data/db/schema/jobs";
import { runs } from "@virtool/data/db/schema/runs";
import { legacySamples } from "@virtool/data/db/schema/samples";
import { uploads } from "@virtool/data/db/schema/uploads";
import { users } from "@virtool/data/db/schema/users";
import {
	createTestDatabase,
	type TestDatabase,
} from "@virtool/data/db/test/fixtures";
import { eq } from "drizzle-orm";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { callServerFn, type SplitServerFnModule } from "../test/serverFn";

const getRequest = vi.fn();

vi.mock("@tanstack/react-start/server", () => ({
	deleteCookie: vi.fn(),
	getCookie: vi.fn(),
	getRequest,
	setCookie: vi.fn(),
}));

vi.mock("@sentry/tanstackstart-react", () => ({
	captureException: vi.fn(),
	setUser: vi.fn(),
	setContext: vi.fn(),
}));

let db: Db;
vi.mock("../composition", () => ({
	client: {},
	get db() {
		return db;
	},
}));

vi.mock("@virtool/data/events/emit", () => ({
	createEmitter: vi.fn(),
	emit: vi.fn(),
}));

const handlers = (await import(
	"./functions.ts?tss-serverfn-split"
)) as SplitServerFnModule;
const { ForbiddenError } = await import("../auth/middleware");
const { seedUser } = await import("@virtool/data/auth/test/fixtures");
const { seedGroup } = await import("@virtool/data/groups/test/fixtures");
const { updateInstrument } = await import("@virtool/data/instruments/data");
const { upsertInstrumentAndRun } = await import("@virtool/data/runs/data");
const { signIn } = await import("../auth/test/fixtures");

let database: TestDatabase;

beforeAll(async () => {
	database = await createTestDatabase();
	db = database.db;
}, 60_000);

afterAll(async () => {
	await database.drop();
});

beforeEach(async () => {
	vi.clearAllMocks();
	await db.delete(legacySamples);
	await db.delete(jobs);
	await db.delete(authSessions);
	await db.delete(uploads);
	await db.delete(runs);
	await db.delete(instruments);
	await db.delete(users);
	getRequest.mockReturnValue(
		new Request("https://virtool.test/_serverFn/test"),
	);
});

/** Authenticate the next call as a user with the given administrator role. */

async function seedSampleRow(
	overrides: Partial<typeof legacySamples.$inferInsert> & { user_id: number },
): Promise<number> {
	return takeFirstOrThrow(
		await db
			.insert(legacySamples)
			.values({
				name: "Sample",
				library_type: "normal",
				created_at: new Date(),
				...overrides,
			})
			.returning({ id: legacySamples.id }),
	).id;
}

function call(name: string, data?: unknown) {
	return callServerFn(handlers, name, data);
}

describe("getSample", () => {
	it("returns 403 when the caller may not read the sample", async () => {
		const owner = await seedUser(db, { username: "owner" });
		const sampleId = await seedSampleRow({ user_id: owner, all_read: false });

		await signIn(db, getRequest, { administratorRole: null });

		await expect(call("getSampleFn", { sampleId })).rejects.toBeInstanceOf(
			ForbiddenError,
		);
	});

	it("returns 404, not 403, for a sample that does not exist", async () => {
		await signIn(db, getRequest, { administratorRole: null });

		await expect(
			call("getSampleFn", { sampleId: 123456 }),
		).rejects.toMatchObject({ name: CLIENT_ERROR_NAME, status: 404 });
	});

	it("returns the sample the owner may read", async () => {
		const userId = await signIn(db, getRequest, { administratorRole: null });
		const sampleId = await seedSampleRow({ user_id: userId });

		const sample = (await call("getSampleFn", { sampleId })) as { id: number };
		expect(sample.id).toBe(sampleId);
	});
});

describe("createSample", () => {
	it("returns 403 when the caller is not in a group that owns the instrument", async () => {
		const userId = await signIn(db, getRequest, { administratorRole: "full" });
		const { instrumentId } = await upsertInstrumentAndRun(
			db,
			{ flowcell: "ABCDE", instrument: "M00123", runNumber: 42 },
			userId,
		);
		const groupId = await seedGroup(db);
		await updateInstrument(db, instrumentId, { groups: [groupId] });

		const upload = takeFirstOrThrow(
			await db
				.insert(uploads)
				.values({
					headerFlowcell: "ABCDE",
					headerInstrument: "M00123",
					headerLane: 1,
					headerRunNumber: 42,
					name: "reads.fq.gz",
					nameOnDisk: "disk-reads.fq.gz",
					ready: true,
					state: "ready",
					type: "reads",
					userId,
				})
				.returning({ id: uploads.id }),
		);

		await expect(
			call("createSampleFn", { files: [upload.id], name: "Sample" }),
		).rejects.toMatchObject({ name: CLIENT_ERROR_NAME, status: 403 });
	});
});

describe("findSamples", () => {
	it("resolves both date bounds against UTC midnight, the upper one inclusively", async () => {
		const userId = await signIn(db, getRequest, { administratorRole: "full" });

		await seedSampleRow({
			user_id: userId,
			name: "Before",
			created_at: new Date("2026-07-31T23:59:59.999Z"),
		});
		await seedSampleRow({
			user_id: userId,
			name: "First",
			created_at: new Date("2026-08-01T00:00:00.000Z"),
		});
		await seedSampleRow({
			user_id: userId,
			name: "Last",
			created_at: new Date("2026-08-31T23:59:59.999Z"),
		});
		await seedSampleRow({
			user_id: userId,
			name: "After",
			created_at: new Date("2026-09-01T00:00:00.000Z"),
		});

		const result = (await call("findSamplesFn", {
			createdAfter: "2026-08-01",
			createdBefore: "2026-08-31",
		})) as { items: { name: string }[] };

		expect(new Set(result.items.map((item) => item.name))).toEqual(
			new Set(["First", "Last"]),
		);
	});

	it("rejects a day no month has", async () => {
		await signIn(db, getRequest, { administratorRole: "full" });

		await expect(
			call("findSamplesFn", { createdAfter: "2026-02-31" }),
		).rejects.toThrow();
	});
});

describe("updateSampleRights", () => {
	it("returns 404 for a sample that does not exist", async () => {
		await signIn(db, getRequest, { administratorRole: "full" });

		await expect(
			call("updateSampleRightsFn", { sampleId: 123456, allRead: true }),
		).rejects.toMatchObject({ name: CLIENT_ERROR_NAME, status: 404 });
	});

	it("refuses a non-owner who is not a full administrator", async () => {
		const owner = await seedUser(db, { username: "owner" });
		const sampleId = await seedSampleRow({ user_id: owner });

		await signIn(db, getRequest, { administratorRole: null });

		await expect(
			call("updateSampleRightsFn", { sampleId, allRead: true }),
		).rejects.toBeInstanceOf(ForbiddenError);
	});

	it("allows the sample owner", async () => {
		const userId = await signIn(db, getRequest, { administratorRole: null });
		const sampleId = await seedSampleRow({ user_id: userId });

		const sample = (await call("updateSampleRightsFn", {
			sampleId,
			allRead: true,
		})) as { allRead: boolean };
		expect(sample.allRead).toBe(true);
	});

	it("allows a full administrator who is not the owner", async () => {
		const owner = await seedUser(db, { username: "owner" });
		const sampleId = await seedSampleRow({ user_id: owner });

		await signIn(db, getRequest, { administratorRole: "full" });

		const sample = (await call("updateSampleRightsFn", {
			sampleId,
			allWrite: true,
		})) as { allWrite: boolean };
		expect(sample.allWrite).toBe(true);
	});
});

describe("deleteSample", () => {
	it("refuses a caller without write rights", async () => {
		const owner = await seedUser(db, { username: "owner" });
		const sampleId = await seedSampleRow({ user_id: owner, all_write: false });

		await signIn(db, getRequest, { administratorRole: null });

		await expect(call("deleteSampleFn", { sampleId })).rejects.toBeInstanceOf(
			ForbiddenError,
		);
	});

	it("returns 400 when an unfinished sample's job is still running", async () => {
		const userId = await signIn(db, getRequest, { administratorRole: null });

		const jobId = takeFirstOrThrow(
			await db
				.insert(jobs)
				.values({
					acquired: true,
					created_at: new Date(),
					state: "running",
					user_id: userId,
					workflow: "create_sample",
				})
				.returning({ id: jobs.id }),
		).id;

		const sampleId = await seedSampleRow({
			user_id: userId,
			ready: false,
			job_id: jobId,
		});

		await expect(call("deleteSampleFn", { sampleId })).rejects.toMatchObject({
			name: CLIENT_ERROR_NAME,
			status: 400,
		});

		// The sample must survive the rejected delete.
		expect(
			await db
				.select()
				.from(legacySamples)
				.where(eq(legacySamples.id, sampleId)),
		).toHaveLength(1);
	});
});
