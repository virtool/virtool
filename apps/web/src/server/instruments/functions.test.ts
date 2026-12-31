import type { Instrument } from "@virtool/contracts";
import type { Db } from "@virtool/data/db/pg";
import { authSessions } from "@virtool/data/db/schema/auth";
import { groups } from "@virtool/data/db/schema/groups";
import { instruments } from "@virtool/data/db/schema/instruments";
import { runs } from "@virtool/data/db/schema/runs";
import { users } from "@virtool/data/db/schema/users";
import {
	createTestDatabase,
	type TestDatabase,
} from "@virtool/data/db/test/fixtures";
import { seedGroup } from "@virtool/data/groups/test/fixtures";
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
const { ForbiddenError } = await import("../auth/middleware");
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

describe("updateInstrument", () => {
	it("changes the name, model, and owning groups", async () => {
		const userId = await signIn(db, getRequest, { administratorRole: "base" });
		const { instrumentId } = await upsertInstrumentAndRun(db, identity, userId);
		const groupId = await seedGroup(db, { name: "bench" });

		const instrument = (await call("updateInstrumentFn", {
			groups: [groupId],
			instrumentId,
			model: " ",
			name: "Hall",
		})) as Instrument;

		expect(instrument).toMatchObject({
			groups: [{ id: groupId, name: "bench" }],
			model: null,
			name: "Hall",
			runCount: 1,
		});
	});

	it("lets only an administrator change the owning groups", async () => {
		const userId = await signIn(db, getRequest, { administratorRole: null });
		const { instrumentId } = await upsertInstrumentAndRun(db, identity, userId);

		await expect(
			call("updateInstrumentFn", { groups: [], instrumentId, name: "Hall" }),
		).rejects.toBeInstanceOf(ForbiddenError);

		const instrument = (await call("updateInstrumentFn", {
			instrumentId,
			name: "Bench",
		})) as Instrument;

		expect(instrument.name).toBe("Bench");
	});

	it("maps a missing instrument and a missing group", async () => {
		const userId = await signIn(db, getRequest, { administratorRole: "base" });
		const { instrumentId } = await upsertInstrumentAndRun(db, identity, userId);

		await expect(
			call("updateInstrumentFn", { instrumentId: 987654, name: "Gone" }),
		).rejects.toMatchObject({ status: 404 });
		await expect(
			call("updateInstrumentFn", { groups: [987654], instrumentId }),
		).rejects.toMatchObject({ status: 400 });
	});
});
