import type { Db } from "@virtool/data/db/pg";
import { takeFirstOrThrow } from "@virtool/data/db/rows";
import {
	analyses,
	analysisSubtractions,
} from "@virtool/data/db/schema/analyses";
import { apiKeys } from "@virtool/data/db/schema/apiKeys";
import { indexes } from "@virtool/data/db/schema/indexes";
import { jobs } from "@virtool/data/db/schema/jobs";
import {
	legacyReferences,
	legacyReferenceUsers,
} from "@virtool/data/db/schema/references";
import { legacySamples } from "@virtool/data/db/schema/samples";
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

const { handleAnalysisCreate, handleAnalysisGet } = await import("./rest");
const { seedApiKey, seedUser } = await import(
	"@virtool/data/auth/test/fixtures"
);
const { basicAuthHeader } = await import("../auth/test/fixtures");

let database: TestDatabase;
let ownerId: number;
let referenceId: number;
let indexId: number;

beforeAll(async () => {
	database = await createTestDatabase();
	db = database.db;
}, 60_000);

afterAll(async () => database.drop());

beforeEach(async () => {
	vi.clearAllMocks();
	await db.delete(analysisSubtractions);
	await db.delete(analyses);
	await db.delete(indexes);
	await db.delete(legacyReferenceUsers);
	await db.delete(legacyReferences);
	await db.delete(legacySamples);
	await db.delete(jobs);
	await db.delete(apiKeys);
	await db.delete(users);

	ownerId = await seedUser(db, { username: "owner" });
	referenceId = takeFirstOrThrow(
		await db
			.insert(legacyReferences)
			.values({ name: "Reference", user_id: ownerId })
			.returning({ id: legacyReferences.id }),
	).id;
	indexId = takeFirstOrThrow(
		await db
			.insert(indexes)
			.values({
				created_at: new Date(),
				manifest: {},
				ready: true,
				reference_id: referenceId,
				user_id: ownerId,
				version: 1,
			})
			.returning({ id: indexes.id }),
	).id;
});

/** Seed the caller `alice` with an API key and return the key. */
async function seedCaller(): Promise<{ userId: number; key: string }> {
	const userId = await seedUser(db);
	return { userId, key: await seedApiKey(db, userId) };
}

async function addReferenceMember(userId: number): Promise<void> {
	await db.insert(legacyReferenceUsers).values({
		reference_id: referenceId,
		user_id: userId,
		build: false,
		modify: false,
		modify_otu: false,
	});
}

async function seedSample(
	overrides: Partial<typeof legacySamples.$inferInsert> = {},
): Promise<number> {
	return takeFirstOrThrow(
		await db
			.insert(legacySamples)
			.values({
				name: `Sample ${Math.random()}`,
				library_type: "normal",
				created_at: new Date(),
				user_id: ownerId,
				...overrides,
			})
			.returning({ id: legacySamples.id }),
	).id;
}

function createRequest(key: string, sampleId: number, body: unknown): Request {
	return new Request(
		`https://virtool.test/api/v1/samples/${sampleId}/analyses`,
		{
			method: "POST",
			headers: {
				authorization: basicAuthHeader("alice", key),
				"content-type": "application/json",
			},
			body: JSON.stringify(body),
		},
	);
}

function getRequest(key: string, analysisId: number): Request {
	return new Request(`https://virtool.test/api/v1/analyses/${analysisId}`, {
		headers: { authorization: basicAuthHeader("alice", key) },
	});
}

describe("handleAnalysisCreate", () => {
	it("creates an analysis and its job for an API key", async () => {
		const { userId, key } = await seedCaller();
		await addReferenceMember(userId);
		const sampleId = await seedSample({ user_id: userId });

		const response = await handleAnalysisCreate(
			createRequest(key, sampleId, { refId: referenceId, workflow: "nuvs" }),
			String(sampleId),
		);

		expect(response.status).toBe(201);
		expect(await response.json()).toMatchObject({
			ready: false,
			workflow: "nuvs",
		});

		const [job] = await db.select().from(jobs);
		expect(job?.workflow).toBe("nuvs");
		expect(job?.user_id).toBe(userId);
	});

	it("returns 403 when the caller may not write to the sample", async () => {
		const { userId, key } = await seedCaller();
		await addReferenceMember(userId);
		const sampleId = await seedSample({ all_read: true, all_write: false });

		const response = await handleAnalysisCreate(
			createRequest(key, sampleId, { refId: referenceId, workflow: "nuvs" }),
			String(sampleId),
		);

		expect(response.status).toBe(403);
		await expect(db.select().from(analyses)).resolves.toHaveLength(0);
	});

	it("returns the web app's message for a reference the caller can't see", async () => {
		const { key } = await seedCaller();
		const sampleId = await seedSample({ all_write: true });

		const response = await handleAnalysisCreate(
			createRequest(key, sampleId, { refId: referenceId, workflow: "nuvs" }),
			String(sampleId),
		);

		expect(response.status).toBe(409);
		expect(await response.json()).toEqual({
			message: "Reference does not exist",
		});
	});

	it("returns 404 for a missing sample", async () => {
		const { key } = await seedCaller();

		const response = await handleAnalysisCreate(
			createRequest(key, 999_999, { refId: referenceId, workflow: "nuvs" }),
			"999999",
		);

		expect(response.status).toBe(404);
	});

	it("returns 422 for an invalid body", async () => {
		const { key } = await seedCaller();
		const sampleId = await seedSample({ all_write: true });

		const response = await handleAnalysisCreate(
			createRequest(key, sampleId, { refId: referenceId, workflow: "bad" }),
			String(sampleId),
		);

		expect(response.status).toBe(422);
	});

	it("returns 400 for a malformed sample id", async () => {
		const { key } = await seedCaller();

		const response = await handleAnalysisCreate(
			createRequest(key, 1, { refId: referenceId, workflow: "nuvs" }),
			"abc",
		);

		expect(response.status).toBe(400);
	});

	it("returns 401 without credentials", async () => {
		const response = await handleAnalysisCreate(
			new Request("https://virtool.test/api/v1/samples/1/analyses", {
				method: "POST",
			}),
			"1",
		);

		expect(response.status).toBe(401);
	});
});

describe("handleAnalysisGet", () => {
	async function seedAnalysis(sampleId: number): Promise<number> {
		const now = new Date();
		return takeFirstOrThrow(
			await db
				.insert(analyses)
				.values({
					created_at: now,
					updated_at: now,
					workflow: "nuvs",
					ready: true,
					results: null,
					legacy_id: null,
					index_id: indexId,
					sample_id: sampleId,
					user_id: ownerId,
				})
				.returning({ id: analyses.id }),
		).id;
	}

	it("returns an analysis the caller may read", async () => {
		const { key } = await seedCaller();
		const analysisId = await seedAnalysis(await seedSample({ all_read: true }));

		const response = await handleAnalysisGet(
			getRequest(key, analysisId),
			String(analysisId),
		);

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ id: analysisId });
	});

	it("returns 403 when the caller may not read the sample", async () => {
		const { key } = await seedCaller();
		const analysisId = await seedAnalysis(
			await seedSample({ all_read: false }),
		);

		const response = await handleAnalysisGet(
			getRequest(key, analysisId),
			String(analysisId),
		);

		expect(response.status).toBe(403);
	});

	it("returns 404 for a missing analysis", async () => {
		const { key } = await seedCaller();

		const response = await handleAnalysisGet(
			getRequest(key, 999_999),
			"999999",
		);

		expect(response.status).toBe(404);
	});
});
