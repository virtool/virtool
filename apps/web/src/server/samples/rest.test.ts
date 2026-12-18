import type { Db } from "@virtool/data/db/pg";
import { takeFirstOrThrow } from "@virtool/data/db/rows";
import { apiKeys } from "@virtool/data/db/schema/apiKeys";
import { jobs } from "@virtool/data/db/schema/jobs";
import {
	legacySamples,
	sampleReads,
	sampleUploads,
} from "@virtool/data/db/schema/samples";
import { uploads } from "@virtool/data/db/schema/uploads";
import { users } from "@virtool/data/db/schema/users";
import {
	createTestDatabase,
	type TestDatabase,
} from "@virtool/data/db/test/fixtures";
import { MemoryStorage } from "@virtool/storage";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";

vi.mock("@tanstack/react-start/server", () => ({
	deleteCookie: vi.fn(),
	getCookie: vi.fn(),
	getRequest: vi.fn(),
	setCookie: vi.fn(),
}));
vi.mock("@sentry/tanstackstart-react", () => ({
	captureException: vi.fn(),
	setUser: vi.fn(),
	setContext: vi.fn(),
}));
vi.mock("@virtool/data/events/emit", () => ({
	createEmitter: vi.fn(),
	emit: vi.fn(),
}));

let db: Db;
vi.mock("../composition", () => ({
	client: {},
	get db() {
		return db;
	},
	storage: new MemoryStorage(),
}));

const { handleSampleCreate, handleSampleGet, handleSamplesFind } = await import(
	"./rest"
);
const { seedApiKey, seedUser } = await import(
	"@virtool/data/auth/test/fixtures"
);
const { basicAuthHeader } = await import("../auth/test/fixtures");
let database: TestDatabase;

beforeAll(async () => {
	database = await createTestDatabase();
	db = database.db;
}, 60_000);

afterAll(async () => database.drop());

beforeEach(async () => {
	vi.clearAllMocks();
	await db.delete(sampleReads);
	await db.delete(sampleUploads);
	await db.delete(legacySamples);
	await db.delete(jobs);
	await db.delete(uploads);
	await db.delete(apiKeys);
	await db.delete(users);
});

async function seedUpload(userId: number): Promise<number> {
	return takeFirstOrThrow(
		await db
			.insert(uploads)
			.values({
				createdAt: new Date(),
				name: "reads.fq.gz",
				nameOnDisk: `disk-${Math.random()}`,
				type: "reads",
				ready: true,
				reserved: false,
				userId,
			})
			.returning({ id: uploads.id }),
	).id;
}

function createRequest(key: string, body: unknown): Request {
	return new Request("https://virtool.test/api/v1/samples", {
		method: "POST",
		headers: {
			authorization: basicAuthHeader("alice", key),
			"content-type": "application/json",
		},
		body: JSON.stringify(body),
	});
}

function getRequest(key: string, sampleId: number): Request {
	return new Request(`https://virtool.test/api/v1/samples/${sampleId}`, {
		headers: { authorization: basicAuthHeader("alice", key) },
	});
}

describe("handleSampleCreate", () => {
	it("creates a sample and its job for an API key", async () => {
		const userId = await seedUser(db, { administratorRole: "full" });
		const key = await seedApiKey(db, userId, { create_sample: true });
		const file = await seedUpload(userId);

		const response = await handleSampleCreate(
			createRequest(key, { name: "Sample 1", files: [file] }),
		);

		expect(response.status).toBe(201);
		expect(await response.json()).toMatchObject({ name: "Sample 1" });

		const [job] = await db.select().from(jobs);
		expect(job?.workflow).toBe("create_sample");
	});

	it("returns 403 when the API key lacks create_sample", async () => {
		const userId = await seedUser(db, { administratorRole: "full" });
		const key = await seedApiKey(db, userId);
		const file = await seedUpload(userId);

		const response = await handleSampleCreate(
			createRequest(key, { name: "Sample 1", files: [file] }),
		);

		expect(response.status).toBe(403);
		await expect(db.select().from(legacySamples)).resolves.toHaveLength(0);
	});

	it("returns 422 for an invalid body", async () => {
		const userId = await seedUser(db, { administratorRole: "full" });
		const key = await seedApiKey(db, userId, { create_sample: true });

		const response = await handleSampleCreate(
			createRequest(key, { name: "Sample 1", files: [] }),
		);

		expect(response.status).toBe(422);
	});

	it("returns the web app's message for a missing upload", async () => {
		const userId = await seedUser(db, { administratorRole: "full" });
		const key = await seedApiKey(db, userId, { create_sample: true });

		const response = await handleSampleCreate(
			createRequest(key, { name: "Sample 1", files: [999_999] }),
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({ message: "File does not exist." });
	});
});

describe("handleSampleGet", () => {
	async function seedSample(userId: number, allRead: boolean) {
		return takeFirstOrThrow(
			await db
				.insert(legacySamples)
				.values({
					name: "Sample",
					library_type: "normal",
					created_at: new Date(),
					user_id: userId,
					all_read: allRead,
				})
				.returning({ id: legacySamples.id }),
		).id;
	}

	it("returns a sample the caller may read", async () => {
		const userId = await seedUser(db);
		const key = await seedApiKey(db, userId);
		const sampleId = await seedSample(userId, false);

		const response = await handleSampleGet(
			getRequest(key, sampleId),
			String(sampleId),
		);

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ id: sampleId });
	});

	it("returns 403 when the caller may not read the sample", async () => {
		const owner = await seedUser(db, { username: "owner" });
		const userId = await seedUser(db);
		const key = await seedApiKey(db, userId);
		const sampleId = await seedSample(owner, false);

		const response = await handleSampleGet(
			getRequest(key, sampleId),
			String(sampleId),
		);

		expect(response.status).toBe(403);
	});

	it("returns 404 for a missing sample", async () => {
		const userId = await seedUser(db);
		const key = await seedApiKey(db, userId);

		const response = await handleSampleGet(getRequest(key, 999_999), "999999");

		expect(response.status).toBe(404);
	});

	it("returns 401 without credentials", async () => {
		const response = await handleSampleGet(
			new Request("https://virtool.test/api/v1/samples/1"),
			"1",
		);

		expect(response.status).toBe(401);
	});
});

describe("handleSamplesFind", () => {
	async function seedSamples(
		userId: number,
		names: string[],
		allRead = false,
	): Promise<void> {
		await db.insert(legacySamples).values(
			names.map((name, index) => ({
				name,
				library_type: "normal" as const,
				created_at: new Date(Date.UTC(2026, 0, index + 1, 12)),
				user_id: userId,
				all_read: allRead,
			})),
		);
	}

	function findRequest(key: string, query = ""): Request {
		return new Request(`https://virtool.test/api/v1/samples${query}`, {
			headers: { authorization: basicAuthHeader("alice", key) },
		});
	}

	it("returns only the samples the caller may read", async () => {
		const owner = await seedUser(db, { username: "owner" });
		const userId = await seedUser(db);
		const key = await seedApiKey(db, userId);
		await seedSamples(owner, ["Private"]);
		await seedSamples(owner, ["Public"], true);
		await seedSamples(userId, ["Own"]);

		const response = await handleSamplesFind(
			findRequest(key, "?sort=name&direction=ascending"),
		);

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			foundCount: 2,
			totalCount: 2,
			page: 1,
			perPage: 25,
			items: [{ name: "Own" }, { name: "Public" }],
		});
	});

	it("filters, sorts, and paginates from the query string", async () => {
		const userId = await seedUser(db);
		const key = await seedApiKey(db, userId);
		await seedSamples(userId, ["Leaf A", "Leaf B", "Leaf C", "Leaf D", "Root"]);

		const response = await handleSamplesFind(
			findRequest(
				key,
				`?term=leaf&users=${userId}&users=999999&createdAfter=2026-01-02&createdBefore=2026-01-04&sort=name&direction=ascending&page=2&perPage=2`,
			),
		);

		expect(await response.json()).toMatchObject({
			foundCount: 3,
			totalCount: 5,
			page: 2,
			pageCount: 2,
			perPage: 2,
			items: [{ name: "Leaf D" }],
		});
	});

	it.each([
		"page=0",
		"page=two",
		"perPage=101",
		"labels=1&labels=x",
		"createdAfter=2026-02-31",
		"sort=host",
	])("returns 422 for %s", async (query) => {
		const userId = await seedUser(db);
		const key = await seedApiKey(db, userId);

		const response = await handleSamplesFind(findRequest(key, `?${query}`));

		expect(response.status).toBe(422);
	});

	it("returns 401 without credentials", async () => {
		const response = await handleSamplesFind(
			new Request("https://virtool.test/api/v1/samples"),
		);

		expect(response.status).toBe(401);
	});
});
