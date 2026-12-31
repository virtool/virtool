import { CLIENT_ERROR_NAME } from "@virtool/contracts";
import type { Db } from "@virtool/data/db/pg";
import { authSessions } from "@virtool/data/db/schema/auth";
import { sampleReads } from "@virtool/data/db/schema/samples";
import {
	type UploadRow,
	uploads as uploadsTable,
} from "@virtool/data/db/schema/uploads";
import { users } from "@virtool/data/db/schema/users";
import {
	createTestDatabase,
	type TestDatabase,
} from "@virtool/data/db/test/fixtures";
import { MemoryStorage } from "@virtool/storage";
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

async function* bodyOf(text: string): AsyncIterable<Uint8Array> {
	yield new TextEncoder().encode(text);
}

const getRequest = vi.fn();
let currentSessionId: number | null = null;
let currentUserId: number | null = null;

import { silenceLogs } from "../test/silenceLogs";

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

vi.mock("../auth/instance", () => ({
	auth: {
		api: {
			getSession: vi.fn(async () =>
				currentSessionId === null || currentUserId === null
					? null
					: {
							session: { id: currentSessionId },
							user: { id: currentUserId },
						},
			),
		},
	},
}));

let db: Db;
vi.mock("../composition", () => ({
	client: {},
	get db() {
		return db;
	},
	storage,
}));

vi.mock("@virtool/data/events/emit", () => ({
	createEmitter: vi.fn(),
	emit: vi.fn(),
}));

vi.mock("../config", () => ({ config: testConfig }));

const storage = new MemoryStorage();
const presignUpload = vi.fn();
(storage as unknown as { presignUpload: unknown }).presignUpload =
	presignUpload;

// Mutable so a test can flip the chunked-upload flag; reset in `beforeEach`.
const testConfig = vi.hoisted(() => ({
	authSecret: "test-auth-secret-test-auth-secret",
	publicOrigin: "https://virtool.test",
	uploadsChunked: false,
	uploadsChunkedConcurrency: 8,
	webauthnRpId: "virtool.test",
}));

const handlers = (await import(
	"./functions.ts?tss-serverfn-split"
)) as SplitServerFnModule;
const { ForbiddenError } = await import("../auth/middleware");
const { seedSession, seedUser } = await import(
	"@virtool/data/auth/test/fixtures"
);
const { sessionCookie } = await import("../auth/test/fixtures");
const { updateSettings } = await import("@virtool/data/settings/data");
const { MAX_UPLOAD_SIZE, DEFAULT_MAX_UPLOAD_SIZE } = await import(
	"@virtool/contracts"
);

let database: TestDatabase;
let cookieHeader = "";

beforeAll(async () => {
	database = await createTestDatabase();
	db = database.db;
}, 60_000);

afterAll(async () => {
	await database.drop();
});

beforeEach(async () => {
	vi.clearAllMocks();
	testConfig.uploadsChunked = false;
	cookieHeader = "";
	currentSessionId = null;
	currentUserId = null;
	await db.delete(sampleReads);
	await db.delete(uploadsTable);
	await db.delete(authSessions);
	await db.delete(users);
	// The settings row outlives the tables cleared above, so a test that moves
	// the maximum would otherwise leave it moved for its successors.
	await updateSettings(db, { maxUploadSize: DEFAULT_MAX_UPLOAD_SIZE });
	getRequest.mockImplementation(
		() =>
			new Request("https://virtool.test/_serverFn/test", {
				headers: cookieHeader ? { cookie: cookieHeader } : {},
			}),
	);
});

/** Authenticate the next call as a user with the given administrator role. */
async function signIn(administratorRole: "full" | null): Promise<number> {
	const userId = await seedUser(db, { administratorRole });
	const { sessionId, token } = await seedSession(db, userId);
	currentSessionId = sessionId;
	currentUserId = userId;
	cookieHeader = sessionCookie({ sessionId, token });
	return userId;
}

async function seedUpload(
	userId: number,
	overrides: Partial<typeof uploadsTable.$inferInsert> = {},
): Promise<UploadRow> {
	const [row] = await db
		.insert(uploadsTable)
		.values({
			createdAt: new Date(),
			name: "reads.fq.gz",
			nameOnDisk: `disk-${Math.random()}`,
			state: "ready",
			size: 10,
			type: "reads",
			uploadedAt: new Date(),
			userId,
			...overrides,
		})
		.returning();
	return row as UploadRow;
}

function call(name: string, data?: unknown) {
	return callServerFn(handlers, name, data);
}

describe("findUploads", () => {
	it("returns the visible uploads to a signed-in user", async () => {
		const userId = await signIn(null);
		await seedUpload(userId, { name: "reads.fq.gz" });

		const result = (await call("findUploadsFn", {
			page: 1,
			perPage: 25,
		})) as { items: { name: string }[] };

		expect(result.items.map((upload) => upload.name)).toEqual(["reads.fq.gz"]);
	});

	it("orders by the requested column and direction", async () => {
		const userId = await signIn(null);
		await seedUpload(userId, { name: "beta.fq.gz" });
		await seedUpload(userId, { name: "alpha.fq.gz" });

		const result = (await call("findUploadsFn", {
			page: 1,
			perPage: 25,
			sort: "name",
			direction: "ascending",
		})) as { items: { name: string }[] };

		expect(result.items.map((upload) => upload.name)).toEqual([
			"alpha.fq.gz",
			"beta.fq.gz",
		]);
	});

	// A direction on its own has nothing to order by, so it must not disturb the
	// default newest-first ordering.
	it("keeps the default order when a direction arrives without a column", async () => {
		const userId = await signIn(null);
		await seedUpload(userId, {
			name: "older.fq.gz",
			createdAt: new Date("2022-01-01T00:00:00Z"),
		});
		await seedUpload(userId, {
			name: "newer.fq.gz",
			createdAt: new Date("2022-02-01T00:00:00Z"),
		});

		const result = (await call("findUploadsFn", {
			page: 1,
			perPage: 25,
			direction: "ascending",
		})) as { items: { name: string }[] };

		expect(result.items.map((upload) => upload.name)).toEqual([
			"newer.fq.gz",
			"older.fq.gz",
		]);
	});

	it("limits the list to the requested run", async () => {
		const userId = await signIn(null);
		await seedUpload(userId);

		await expect(
			call("findUploadsFn", { page: 1, perPage: 25, runId: 404 }),
		).resolves.toMatchObject({ foundCount: 0, totalCount: 1 });
	});

	it("groups the list by run when asked", async () => {
		const userId = await signIn(null);
		await seedUpload(userId);

		await expect(
			call("findUploadsFn", { groupByRun: true, page: 1, perPage: 25 }),
		).resolves.toMatchObject({
			runGroups: [{ fileCount: 1, instrument: null, run: null }],
		});
		await expect(
			call("findUploadsFn", { page: 1, perPage: 25 }),
		).resolves.toMatchObject({ runGroups: null });
	});

	it("rejects a column it does not sort by", async () => {
		await signIn(null);

		await expect(
			call("findUploadsFn", { page: 1, perPage: 25, sort: "nameOnDisk" }),
		).rejects.toThrow();
	});
});

describe("deleteUpload", () => {
	it("refuses a user without the remove_file permission", async () => {
		const userId = await signIn(null);
		const upload = await seedUpload(userId);

		await expect(
			call("deleteUploadFn", { id: upload.id }),
		).rejects.toBeInstanceOf(ForbiddenError);
	});

	it("deletes an upload for a permitted user", async () => {
		silenceLogs();
		const userId = await signIn("full");
		const upload = await seedUpload(userId);

		await call("deleteUploadFn", { id: upload.id });

		expect(await db.select().from(uploadsTable)).toHaveLength(0);
	});

	it("maps a missing upload to a 404", async () => {
		await signIn("full");

		await expect(call("deleteUploadFn", { id: 404 })).rejects.toMatchObject({
			name: CLIENT_ERROR_NAME,
			message: "Upload not found.",
			status: 404,
		});
	});

	it("maps a claimed upload to a 409", async () => {
		const userId = await signIn("full");
		const upload = await seedUpload(userId);
		await db.insert(sampleReads).values({
			sample: "sample-1",
			name: "reads_1.fq.gz",
			name_on_disk: "reads_1.fq.gz",
			upload: upload.id,
		});

		await expect(
			call("deleteUploadFn", { id: upload.id }),
		).rejects.toMatchObject({
			name: CLIENT_ERROR_NAME,
			message: "Upload is reserved and in use.",
			status: 409,
		});
	});
});

describe("initUpload", () => {
	it("refuses a user without the upload_file permission", async () => {
		await signIn(null);

		await expect(
			call("initUploadFn", { name: "reads.fq.gz", type: "reads", size: 5 }),
		).rejects.toBeInstanceOf(ForbiddenError);
	});

	it("rejects initialization when direct uploads are off", async () => {
		await signIn("full");

		await expect(
			call("initUploadFn", {
				name: "reads.fq.gz",
				type: "reads",
				size: 5,
			}),
		).rejects.toMatchObject({
			message: "Direct uploads are unavailable on this deployment.",
			status: 503,
		});
		expect(await db.select().from(uploadsTable)).toHaveLength(0);
		expect(presignUpload).not.toHaveBeenCalled();
	});

	it("reserves an unfinished row and returns the SAS when chunked is on", async () => {
		testConfig.uploadsChunked = true;
		presignUpload.mockResolvedValue("https://fd/c/blob?sig=x");
		const userId = await signIn("full");

		const result = (await call("initUploadFn", {
			name: "reads.fq.gz",
			type: "reads",
			size: 4096,
		})) as {
			uploadId: number;
			url: string;
			blockSize: number;
			concurrency: number;
		};

		expect(result.url).toBe("https://fd/c/blob?sig=x");
		expect(result.blockSize).toBe(16 * 1024 * 1024);
		expect(result.concurrency).toBe(8);

		const [row] = await db
			.select()
			.from(uploadsTable)
			.where(eq(uploadsTable.id, result.uploadId));
		expect(row?.state).toBe("uploading");
		expect(row?.userId).toBe(userId);
		expect(row?.expectedSize).toBe(4096);
		expect(presignUpload).toHaveBeenCalledWith(
			row?.storageKey,
			expect.objectContaining({ expiresIn: expect.any(Number) }),
		);
	});

	it("accepts a file at the application upload ceiling", async () => {
		testConfig.uploadsChunked = true;
		presignUpload.mockResolvedValue("https://fd/c/blob?sig=x");
		await signIn("full");
		await updateSettings(db, { maxUploadSize: MAX_UPLOAD_SIZE });

		const result = (await call("initUploadFn", {
			name: "reads.fq.gz",
			type: "reads",
			size: MAX_UPLOAD_SIZE,
		})) as { blockSize: number };

		expect(result.blockSize).toBe(16 * 1024 * 1024);
	});

	it("maps a file larger than the application upload ceiling to a 413", async () => {
		testConfig.uploadsChunked = true;
		await signIn("full");
		await updateSettings(db, { maxUploadSize: MAX_UPLOAD_SIZE });

		await expect(
			call("initUploadFn", {
				name: "reads.fq.gz",
				type: "reads",
				size: MAX_UPLOAD_SIZE + 1,
			}),
		).rejects.toMatchObject({ status: 413 });

		expect(presignUpload).not.toHaveBeenCalled();
	});

	it("refuses a file above the configured maximum before reserving it", async () => {
		testConfig.uploadsChunked = true;
		await signIn("full");
		await updateSettings(db, { maxUploadSize: 1024 });

		await expect(
			call("initUploadFn", { name: "reads.fq.gz", type: "reads", size: 1025 }),
		).rejects.toMatchObject({
			message: "File exceeds the maximum upload size of 1,024 bytes.",
			status: 413,
		});

		expect(await db.select().from(uploadsTable)).toHaveLength(0);
		expect(presignUpload).not.toHaveBeenCalled();
	});

	it("publishes the configured maximum as the upload policy", async () => {
		await signIn(null);
		await updateSettings(db, { maxUploadSize: 1024 });

		await expect(call("getUploadPolicyFn")).resolves.toEqual({
			maxUploadSize: 1024,
		});
	});

	it("drops the reservation when presigning fails", async () => {
		testConfig.uploadsChunked = true;
		presignUpload.mockRejectedValue(new Error("presign failed"));
		await signIn("full");

		await expect(
			call("initUploadFn", { name: "reads.fq.gz", type: "reads", size: 4096 }),
		).rejects.toThrow("presign failed");

		expect(await db.select().from(uploadsTable)).toHaveLength(0);
	});
});

describe("finalizeChunkedUpload", () => {
	it("queues the caller's upload for processing with the stored size", async () => {
		const userId = await signIn("full");
		const upload = await seedUpload(userId, {
			state: "uploading",
			storageKey: "uploads/finalize",
		});
		await storage.write("uploads/finalize", bodyOf("hello"));

		const result = (await call("finalizeChunkedUploadFn", {
			id: upload.id,
		})) as { size: number; state: string };

		expect(result).toMatchObject({ size: 5, state: "processing" });
	});

	it("maps an upload whose bytes never arrived to a 409", async () => {
		const userId = await signIn("full");
		const upload = await seedUpload(userId, {
			state: "uploading",
			storageKey: "uploads/missing",
		});

		await expect(
			call("finalizeChunkedUploadFn", { id: upload.id }),
		).rejects.toMatchObject({
			name: CLIENT_ERROR_NAME,
			message: "Upload is not complete.",
			status: 409,
		});
	});

	it("maps a commit that does not match the declared size to a 409", async () => {
		const userId = await signIn("full");
		const upload = await seedUpload(userId, {
			state: "uploading",
			storageKey: "uploads/short",
			expectedSize: 5,
		});
		await storage.write("uploads/short", bodyOf("hi"));

		await expect(
			call("finalizeChunkedUploadFn", { id: upload.id }),
		).rejects.toMatchObject({
			name: CLIENT_ERROR_NAME,
			message: "Upload size does not match the declared size.",
			status: 409,
		});
	});
});

describe("retryUploadProcessing", () => {
	it("returns 403 without permission to upload", async () => {
		const userId = await signIn(null);
		const upload = await seedUpload(userId);

		await expect(
			call("retryUploadProcessingFn", { id: upload.id }),
		).rejects.toBeInstanceOf(ForbiddenError);
	});

	it("returns 404 for an upload that does not exist", async () => {
		await signIn("full");

		await expect(
			call("retryUploadProcessingFn", { id: 123456 }),
		).rejects.toMatchObject({ name: CLIENT_ERROR_NAME, status: 404 });
	});
});

describe("cancelChunkedUpload", () => {
	it("deletes the caller's unfinished upload", async () => {
		const userId = await signIn("full");
		const upload = await seedUpload(userId, {
			state: "uploading",
			storageKey: "uploads/cancel",
		});

		await call("cancelChunkedUploadFn", { id: upload.id });

		const [row] = await db
			.select()
			.from(uploadsTable)
			.where(eq(uploadsTable.id, upload.id));
		expect(row).toBeUndefined();
	});
});
