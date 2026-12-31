import type { Run, RunSampleSearchResult } from "@virtool/contracts";
import type { Db } from "@virtool/data/db/pg";
import { authSessions } from "@virtool/data/db/schema/auth";
import { groups } from "@virtool/data/db/schema/groups";
import { instruments } from "@virtool/data/db/schema/instruments";
import { runs } from "@virtool/data/db/schema/runs";
import { legacySamples } from "@virtool/data/db/schema/samples";
import { users } from "@virtool/data/db/schema/users";
import {
	createTestDatabase,
	type TestDatabase,
} from "@virtool/data/db/test/fixtures";
import { addToGroup, seedGroup } from "@virtool/data/groups/test/fixtures";
import { updateInstrument } from "@virtool/data/instruments/data";
import { upsertInstrumentAndRun } from "@virtool/data/runs/data";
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

const handlers = (await import(
	"./functions.ts?tss-serverfn-split"
)) as SplitServerFnModule;
const { signIn } = await import("../auth/test/fixtures");

const identity = {
	flowcell: "000000000-A1B2C",
	instrument: "M01234",
	runNumber: 7,
};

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
	await db.delete(authSessions);
	await db.delete(legacySamples);
	await db.delete(runs);
	await db.delete(instruments);
	await db.delete(groups);
	await db.delete(users);
	getRequest.mockReturnValue(
		new Request("https://virtool.test/_serverFn/test"),
	);
});

function call(name: string, data?: unknown) {
	return callServerFn(handlers, name, data);
}

describe("claimRun", () => {
	it("makes the caller the technician, then refuses another claim", async () => {
		const userId = await signIn(db, getRequest, { administratorRole: null });
		const { runId } = await upsertInstrumentAndRun(db, identity, userId);

		const run = (await call("claimRunFn", { runId })) as Run;

		expect(run.technician?.id).toBe(userId);
		await expect(call("claimRunFn", { runId })).rejects.toMatchObject({
			status: 409,
		});
	});

	it("allows only members of an owning group", async () => {
		const userId = await signIn(db, getRequest, { administratorRole: "full" });
		const { instrumentId, runId } = await upsertInstrumentAndRun(
			db,
			identity,
			userId,
		);
		const groupId = await seedGroup(db, { name: "bench" });
		await updateInstrument(db, instrumentId, { groups: [groupId] });

		await expect(call("claimRunFn", { runId })).rejects.toMatchObject({
			status: 403,
		});

		await addToGroup(db, userId, groupId);

		expect(((await call("claimRunFn", { runId })) as Run).technician?.id).toBe(
			userId,
		);
	});
});

describe("findRuns", () => {
	it("limits the list to the requested instruments", async () => {
		const userId = await signIn(db, getRequest, { administratorRole: null });
		await upsertInstrumentAndRun(db, identity, userId);

		await expect(
			call("findRunsFn", {
				instrumentIds: [987654],
				page: 1,
				perPage: 25,
				term: "",
			}),
		).resolves.toMatchObject({ foundCount: 0, totalCount: 1 });
	});

	it("limits the list to the requested technicians", async () => {
		const userId = await signIn(db, getRequest, { administratorRole: null });
		await upsertInstrumentAndRun(db, identity, userId);

		await expect(
			call("findRunsFn", {
				page: 1,
				perPage: 25,
				technicianIds: [userId],
				term: "",
			}),
		).resolves.toMatchObject({ foundCount: 0, totalCount: 1 });
	});
});

describe("getRun", () => {
	it("maps a missing run to a 404", async () => {
		await signIn(db, getRequest, { administratorRole: null });

		await expect(call("getRunFn", { runId: 987654 })).rejects.toMatchObject({
			status: 404,
		});
	});
});

describe("updateRun", () => {
	it("sets and clears the technician", async () => {
		const userId = await signIn(db, getRequest, { administratorRole: null });
		const { runId } = await upsertInstrumentAndRun(db, identity, userId);

		const set = (await call("updateRunFn", {
			runId,
			technicianId: userId,
		})) as Run;
		const cleared = (await call("updateRunFn", {
			runId,
			technicianId: null,
		})) as Run;

		expect(set.technician?.id).toBe(userId);
		expect(cleared.technician).toBeNull();
	});

	it("applies the caller's identity and role to a technician change", async () => {
		const memberId = await signIn(db, getRequest, { username: "member" });
		const { instrumentId, runId } = await upsertInstrumentAndRun(
			db,
			identity,
			memberId,
		);
		const groupId = await seedGroup(db, { name: "bench" });
		await addToGroup(db, memberId, groupId);
		await updateInstrument(db, instrumentId, { groups: [groupId] });
		const data = { runId, technicianId: memberId };

		await signIn(db, getRequest, { username: "outsider" });

		await expect(call("updateRunFn", data)).rejects.toMatchObject({
			message:
				"Only administrators, the current technician, and members of a group that owns the instrument can change the technician.",
			status: 403,
		});

		const administratorId = await signIn(db, getRequest, {
			administratorRole: "base",
			username: "administrator",
		});

		await expect(call("updateRunFn", data)).resolves.toMatchObject({
			technician: { id: memberId },
		});
		await expect(
			call("updateRunFn", { runId, technicianId: administratorId }),
		).rejects.toMatchObject({
			message:
				"The technician must be a member of a group that owns the instrument.",
			status: 403,
		});
	});
});

describe("findRunSamples", () => {
	it("returns only the samples that the caller may read", async () => {
		const ownerId = await signIn(db, getRequest, {
			administratorRole: null,
			username: "owner",
		});
		const { runId } = await upsertInstrumentAndRun(db, identity, ownerId);
		await db.insert(legacySamples).values(
			[
				{ all_read: true, name: "Open" },
				{ all_read: false, name: "Private" },
			].map((sample) => ({
				...sample,
				created_at: new Date(),
				library_type: "normal" as const,
				run_id: runId,
				user_id: ownerId,
			})),
		);

		async function findNames() {
			const { items } = (await call("findRunSamplesFn", {
				page: 1,
				perPage: 25,
				runId,
			})) as RunSampleSearchResult;
			return items.map((sample) => sample.name);
		}

		expect(await findNames()).toEqual(["Open", "Private"]);

		await signIn(db, getRequest, {
			administratorRole: null,
			username: "other",
		});

		expect(await findNames()).toEqual(["Open"]);
	});

	it("tells an outsider only how many samples are hidden, on every page", async () => {
		const ownerId = await signIn(db, getRequest, {
			administratorRole: null,
			username: "owner",
		});
		const { runId } = await upsertInstrumentAndRun(db, identity, ownerId);
		await db.insert(legacySamples).values(
			[
				{ all_read: true, name: "Open A" },
				{ all_read: true, name: "Open B" },
				{ all_read: false, name: "Private A" },
				{ all_read: false, name: "Private B" },
				{ all_read: false, name: "Private C" },
			].map((sample) => ({
				...sample,
				created_at: new Date(),
				library_type: "normal" as const,
				run_id: runId,
				user_id: ownerId,
			})),
		);
		await signIn(db, getRequest, {
			administratorRole: null,
			username: "outsider",
		});

		for (const [page, name] of [
			[1, "Open A"],
			[2, "Open B"],
		] as const) {
			const result = (await call("findRunSamplesFn", {
				page,
				perPage: 1,
				runId,
			})) as RunSampleSearchResult;

			expect(result).toEqual({
				foundCount: 2,
				items: [expect.objectContaining({ name })],
				page,
				pageCount: 2,
				perPage: 1,
				totalCount: 2,
				unreadableCount: 3,
			});
			expect(JSON.stringify(result)).not.toContain("Private");
		}
	});
});
