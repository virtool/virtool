import { eq } from "drizzle-orm";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	onTestFinished,
} from "vitest";
import { seedUser } from "../auth/test/fixtures";
import type { Db } from "../db/pg";
import { takeFirstOrThrow } from "../db/rows";
import { groups } from "../db/schema/groups";
import { instruments } from "../db/schema/instruments";
import { runEntries, runs } from "../db/schema/runs";
import { legacySamples } from "../db/schema/samples";
import { uploads } from "../db/schema/uploads";
import { users } from "../db/schema/users";
import { createTestDatabase, type TestDatabase } from "../db/test/fixtures";
import { addToGroup, seedGroup } from "../groups/test/fixtures";
import { updateInstrument } from "../instruments/data";
import { resolveSampleActor } from "../samples/data";
import { collectFrames } from "../test/frames";
import { getBackendPid, waitForLockWait } from "../test/locks";
import {
	type CreateRunValues,
	claimRun,
	createRun,
	findRuns,
	getRun,
	listRunsForUser,
	RunAlreadyClaimedError,
	RunClaimForbiddenError,
	RunGroupNotFoundError,
	RunNotFoundError,
	RunTechnicianForbiddenError,
	RunTechnicianNotFoundError,
	updateRun,
	upsertInstrumentAndRun,
} from "./data";

let database: TestDatabase;
let db: Db;
let userId: number;

const identity = {
	flowcell: "000000000-A1B2C",
	instrument: "M01234",
	runNumber: 7,
};

beforeAll(async () => {
	database = await createTestDatabase();
	db = database.db;
}, 60_000);

afterAll(async () => {
	await database.drop();
});

beforeEach(async () => {
	await db.delete(legacySamples);
	await db.delete(uploads);
	await db.delete(runs);
	await db.delete(instruments);
	await db.delete(groups);
	await db.delete(users);
	userId = await seedUser(db);
});

function values(overrides: Partial<CreateRunValues> = {}): CreateRunValues {
	return {
		autoCreate: true,
		entries: [],
		groupId: null,
		libraryType: "normal",
		name: "Run 1",
		technicianId: null,
		userId,
		...overrides,
	};
}

function entry(sheetSampleId: string, sampleName: string | null = null) {
	return {
		index: "ACGT",
		index2: null,
		sampleName,
		sampleProject: null,
		sheetSampleId,
	};
}

describe("createRun", () => {
	it("declares a run with its defaults and sheet entries", async () => {
		const groupId = await seedGroup(db, { name: "bench" });

		const run = await createRun(
			db,
			values({
				entries: [entry("S1", "Leaf"), entry("S2")],
				groupId,
				libraryType: "amplicon",
			}),
		);

		expect(run).toMatchObject({
			autoCreate: true,
			flowcell: null,
			group: { id: groupId, name: "bench" },
			instrument: null,
			libraryType: "amplicon",
			origin: "declared",
			runNumber: null,
			technician: null,
			user: { id: userId, username: "alice", kind: "human" },
		});
		expect(run.entries.map((e) => [e.sheetSampleId, e.sampleName])).toEqual([
			["S1", "Leaf"],
			["S2", null],
		]);
		expect(run.entries[0]).toMatchObject({
			claimedAt: null,
			error: null,
			sample: null,
		});
	});

	it("collapses lane rows into one entry per sheet sample id", async () => {
		const run = await createRun(
			db,
			values({ entries: [entry("S1", "Lane 1"), entry("S1", "Lane 2")] }),
		);

		expect(run.entries.map((e) => e.sampleName)).toEqual(["Lane 1"]);
	});

	it("emits a runs create event", async () => {
		let runId = 0;

		const frames = await collectFrames(database.client, async () => {
			runId = (await createRun(db, values())).id;
		});

		expect(frames).toEqual([
			{ domain: "runs", resource_id: runId, operation: "create" },
		]);
	});

	it("rejects a group or technician that does not exist", async () => {
		await expect(
			createRun(db, values({ groupId: 987654 })),
		).rejects.toBeInstanceOf(RunGroupNotFoundError);
		await expect(
			createRun(db, values({ technicianId: 987654 })),
		).rejects.toBeInstanceOf(RunTechnicianNotFoundError);
	});
});

describe("upsertInstrumentAndRun", () => {
	it("records a new instrument and detected run once", async () => {
		const [first, second] = await Promise.all([
			upsertInstrumentAndRun(db, identity, userId),
			upsertInstrumentAndRun(db, identity, userId),
		]);

		expect(second).toEqual(first);

		const run = await getRun(db, first.runId);

		expect(run).toMatchObject({
			flowcell: identity.flowcell,
			instrument: { id: first.instrumentId, serial: "M01234" },
			origin: "detected",
			runNumber: 7,
			user: { id: userId },
		});
	});

	it("reuses the instrument for a new run", async () => {
		const first = await upsertInstrumentAndRun(db, identity, userId);
		const second = await upsertInstrumentAndRun(
			db,
			{ ...identity, runNumber: 8 },
			userId,
		);

		expect(second.instrumentId).toBe(first.instrumentId);
		expect(second.runId).not.toBe(first.runId);
	});
});

describe("getRun", () => {
	it("leaves out an entry's sample when the actor can't read it", async () => {
		const outsider = await seedUser(db, { username: "bob" });
		const { id } = await createRun(db, values({ entries: [entry("S1")] }));
		const { sampleId } = takeFirstOrThrow(
			await db
				.insert(legacySamples)
				.values({
					created_at: new Date(),
					library_type: "normal",
					name: "Leaf",
					user_id: userId,
				})
				.returning({ sampleId: legacySamples.id }),
		);
		await db
			.update(runEntries)
			.set({ sampleId })
			.where(eq(runEntries.runId, id));

		const [forOwner, forOutsider] = await Promise.all(
			[userId, outsider].map(async (actorId) =>
				getRun(db, id, await resolveSampleActor(db, actorId)),
			),
		);

		expect(forOwner?.entries[0]?.sample).toEqual({
			id: sampleId,
			name: "Leaf",
		});
		expect(forOutsider?.entries).toHaveLength(1);
		expect(forOutsider?.entries[0]?.sample).toBeNull();
	});
});

describe("findRuns", () => {
	it("pages runs newest first and matches the name or flowcell", async () => {
		await createRun(db, values({ name: "Spring" }));
		await upsertInstrumentAndRun(db, identity, userId);
		await createRun(db, values({ name: "Autumn" }));

		const all = await findRuns(db, { page: 1, perPage: 2, term: "" });

		expect(all).toMatchObject({
			foundCount: 3,
			page: 1,
			pageCount: 2,
			perPage: 2,
			totalCount: 3,
		});
		expect(all.items.map((run) => run.name)).toEqual([
			"Autumn",
			"M01234_7_000000000-A1B2C",
		]);

		const byFlowcell = await findRuns(db, {
			page: 1,
			perPage: 25,
			term: "a1b2",
		});

		expect(byFlowcell.items.map((run) => run.origin)).toEqual(["detected"]);
		expect(byFlowcell.totalCount).toBe(3);
	});

	it("matches the name or serial of the instrument", async () => {
		await createRun(db, values({ name: "Spring" }));
		const { instrumentId, runId } = await upsertInstrumentAndRun(
			db,
			identity,
			userId,
		);
		await updateInstrument(db, instrumentId, { name: "Hall" });
		// The detected name starts with the serial, which would match on its own.
		await updateRun(db, runId, { name: "Autumn" }, userId);

		for (const term of ["hall", "m012"]) {
			const found = await findRuns(db, { page: 1, perPage: 25, term });

			expect(found.items.map((run) => run.id)).toEqual([runId]);
			expect(found.foundCount).toBe(1);
		}
	});

	it("filters by any of the instruments, together with the term", async () => {
		await createRun(db, values({ name: "Spring" }));
		const { instrumentId, runId } = await upsertInstrumentAndRun(
			db,
			identity,
			userId,
		);
		const other = await upsertInstrumentAndRun(
			db,
			{ ...identity, instrument: "M09999" },
			userId,
		);
		const options = { instrumentIds: [instrumentId], page: 1, perPage: 25 };

		const found = await findRuns(db, { ...options, term: "" });

		expect(found.items.map((run) => run.id)).toEqual([runId]);
		expect(found).toMatchObject({ foundCount: 1, totalCount: 3 });
		expect(
			(await findRuns(db, { ...options, term: "M09999" })).foundCount,
		).toBe(0);

		const both = await findRuns(db, {
			...options,
			instrumentIds: [instrumentId, other.instrumentId],
			term: "",
		});

		expect(both.items.map((run) => run.id).sort()).toEqual(
			[runId, other.runId].sort(),
		);
		expect(
			(await findRuns(db, { ...options, instrumentIds: [], term: "" }))
				.foundCount,
		).toBe(3);
	});

	it("filters by any of the technicians, together with the instrument", async () => {
		const first = await seedUser(db, { username: "first" });
		const second = await seedUser(db, { username: "second" });
		await createRun(db, values({ name: "None" }));
		await createRun(db, values({ name: "First", technicianId: first }));
		await createRun(db, values({ name: "Second", technicianId: second }));
		const { instrumentId, runId } = await upsertInstrumentAndRun(
			db,
			identity,
			userId,
		);
		await claimRun(db, runId, first);
		const options = { page: 1, perPage: 25, term: "" };

		const one = await findRuns(db, { ...options, technicianIds: [second] });

		expect(one.items.map((run) => run.name)).toEqual(["Second"]);
		expect(one).toMatchObject({ foundCount: 1, totalCount: 4 });
		expect(
			(await findRuns(db, { ...options, technicianIds: [first, second] }))
				.foundCount,
		).toBe(3);

		const both = await findRuns(db, {
			...options,
			instrumentIds: [instrumentId],
			technicianIds: [first],
		});

		expect(both.items.map((run) => run.id)).toEqual([runId]);
	});
});

describe("first seen", () => {
	const recordedAt = new Date("2026-06-01T12:00:00.000Z");

	async function detect(runNumber: number, createdAt = recordedAt) {
		const { runId } = await upsertInstrumentAndRun(
			db,
			{ ...identity, runNumber },
			userId,
		);
		await db.update(runs).set({ createdAt }).where(eq(runs.id, runId));

		return runId;
	}

	async function addUpload(
		runNumber: number,
		createdAt: Date | null,
		deletedAt: Date | null = null,
	) {
		await db.insert(uploads).values({
			createdAt,
			deletedAt,
			headerFlowcell: identity.flowcell,
			headerInstrument: identity.instrument,
			headerLane: 1,
			headerRunNumber: runNumber,
			state: "ready",
			type: "reads",
			userId,
		});
	}

	async function addSample(runId: number, createdAt: Date) {
		await db.insert(legacySamples).values({
			created_at: createdAt,
			library_type: "normal",
			name: `Sample ${runId} ${createdAt.toISOString()}`,
			run_id: runId,
			user_id: userId,
		});
	}

	it("dates a run by its oldest upload, deleted or not", async () => {
		const runId = await detect(1);
		const uploadedAt = new Date("2026-01-02T03:04:05.000Z");
		await addUpload(1, new Date("2026-02-01T00:00:00.000Z"));
		await addUpload(1, uploadedAt, recordedAt);
		await addUpload(1, null);
		await addUpload(2, new Date("2025-01-01T00:00:00.000Z"));
		await addSample(runId, new Date("2026-03-01T00:00:00.000Z"));

		const run = await getRun(db, runId);

		expect(run.firstSeenAt).toEqual(uploadedAt);
		expect(run.createdAt).toEqual(recordedAt);
	});

	it("dates a run by a sample older than its uploads", async () => {
		const runId = await detect(1);
		const sampledAt = new Date("2025-11-30T23:30:00.000Z");
		await addSample(runId, sampledAt);
		await addSample(runId, new Date("2026-04-01T00:00:00.000Z"));
		await addUpload(1, new Date("2026-02-01T00:00:00.000Z"));

		expect((await getRun(db, runId)).firstSeenAt).toEqual(sampledAt);
	});

	it("falls back to when the run was recorded", async () => {
		const runId = await detect(1);
		await addUpload(1, null);

		expect((await getRun(db, runId)).firstSeenAt).toEqual(recordedAt);
	});

	it("orders and pages runs by when they were first seen", async () => {
		const oldest = await detect(1, new Date("2026-06-03T00:00:00.000Z"));
		const newest = await detect(2, new Date("2026-06-01T00:00:00.000Z"));
		const middle = await detect(3, new Date("2026-06-02T00:00:00.000Z"));
		const tied = await detect(4, new Date("2026-06-02T00:00:00.000Z"));
		await addUpload(1, new Date("2026-01-01T00:00:00.000Z"));
		await addSample(middle, new Date("2026-03-01T00:00:00.000Z"));
		await addSample(tied, new Date("2026-03-01T00:00:00.000Z"));
		await db.update(runs).set({ technicianId: userId });

		const pages = await Promise.all(
			[1, 2].map((page) => findRuns(db, { page, perPage: 2, term: "" })),
		);
		const listed = await listRunsForUser(db, userId);

		const expected = [newest, tied, middle, oldest];
		expect(pages.flatMap((page) => page.items.map((run) => run.id))).toEqual(
			expected,
		);
		expect(listed.map((run) => run.id)).toEqual(expected);
	});
});

describe("updateRun", () => {
	it("sets and clears the technician", async () => {
		const technicianId = await seedUser(db, { username: "tech" });
		const { id } = await createRun(db, values());

		const set = await updateRun(
			db,
			id,
			{ technicianId, name: "Renamed" },
			userId,
		);
		const cleared = await updateRun(db, id, { technicianId: null }, userId);

		expect(set.technician).toEqual({
			id: technicianId,
			username: "tech",
			kind: "human",
		});
		expect(set.name).toBe("Renamed");
		expect(cleared.technician).toBeNull();
	});

	it("throws when the run does not exist", async () => {
		await expect(
			updateRun(db, 987654, { name: "Gone" }, userId),
		).rejects.toBeInstanceOf(RunNotFoundError);
		await expect(
			updateRun(db, 987654, { technicianId: userId }, userId),
		).rejects.toBeInstanceOf(RunNotFoundError);
	});

	it("assigns a technician on an owned instrument only from an owning group", async () => {
		const outsider = await seedUser(db, { username: "bob" });
		const bench = await seedGroup(db, { name: "bench" });
		await addToGroup(db, userId, bench);
		const { instrumentId, runId } = await upsertInstrumentAndRun(
			db,
			identity,
			userId,
		);
		await updateInstrument(db, instrumentId, { groups: [bench] });

		await expect(
			updateRun(db, runId, { technicianId: outsider }, userId),
		).rejects.toBeInstanceOf(RunClaimForbiddenError);
		expect((await getRun(db, runId)).technician).toBeNull();

		const assigned = await updateRun(
			db,
			runId,
			{ technicianId: userId },
			userId,
		);

		expect(assigned.technician?.id).toBe(userId);

		const cleared = await updateRun(db, runId, { technicianId: null }, userId);

		expect(cleared.technician).toBeNull();
	});

	it("accepts any technician on a run without an instrument", async () => {
		const outsider = await seedUser(db, { username: "bob" });
		const { id } = await createRun(db, values());

		const assigned = await updateRun(
			db,
			id,
			{ technicianId: outsider },
			userId,
		);

		expect(assigned.technician).toEqual({
			id: outsider,
			username: "bob",
			kind: "human",
		});
	});
});

describe("technician changes", () => {
	let bench: number;
	let member: number;
	let outsider: number;
	let runId: number;

	beforeEach(async () => {
		bench = await seedGroup(db, { name: "bench" });
		member = await seedUser(db, { username: "member" });
		outsider = await seedUser(db, { username: "outsider" });
		await addToGroup(db, member, bench);
		await addToGroup(db, userId, bench);
		const created = await upsertInstrumentAndRun(db, identity, userId);
		runId = created.runId;
		await updateInstrument(db, created.instrumentId, { groups: [bench] });
	});

	async function setTechnician(technicianId: number | null) {
		await db.update(runs).set({ technicianId }).where(eq(runs.id, runId));
	}

	async function change(actorId: number, technicianId: number | null) {
		const run = await updateRun(db, runId, { technicianId }, actorId);
		return run.technician?.id ?? null;
	}

	it("lets a member set, replace, and clear the technician", async () => {
		expect(await change(member, member)).toBe(member);
		expect(await change(member, userId)).toBe(userId);
		expect(await change(member, null)).toBeNull();
	});

	it("refuses an outsider who sets, replaces, or clears", async () => {
		await expect(change(outsider, member)).rejects.toBeInstanceOf(
			RunTechnicianForbiddenError,
		);
		await expect(change(outsider, outsider)).rejects.toBeInstanceOf(
			RunTechnicianForbiddenError,
		);

		await setTechnician(userId);

		await expect(change(outsider, member)).rejects.toBeInstanceOf(
			RunTechnicianForbiddenError,
		);
		await expect(change(outsider, null)).rejects.toBeInstanceOf(
			RunTechnicianForbiddenError,
		);
		expect((await getRun(db, runId)).technician?.id).toBe(userId);
	});

	it("changes nothing and emits nothing when refused", async () => {
		const frames = await collectFrames(database.client, async () => {
			await expect(
				updateRun(db, runId, { name: "New", technicianId: member }, outsider),
			).rejects.toBeInstanceOf(RunTechnicianForbiddenError);
		});

		expect(frames).toEqual([]);
		expect((await getRun(db, runId)).name).not.toBe("New");
	});

	it("lets the current technician hand over after leaving the group", async () => {
		await setTechnician(outsider);

		expect(await change(outsider, member)).toBe(member);
		await expect(change(outsider, null)).rejects.toBeInstanceOf(
			RunTechnicianForbiddenError,
		);
	});

	it("lets the current technician clear after leaving the group", async () => {
		await setTechnician(outsider);

		expect(await change(outsider, null)).toBeNull();
	});

	it("lets an administrator choose a member, but not themselves", async () => {
		const administrator = await seedUser(db, {
			administratorRole: "base",
			username: "administrator",
		});

		expect(await change(administrator, member)).toBe(member);
		await expect(change(administrator, administrator)).rejects.toBeInstanceOf(
			RunClaimForbiddenError,
		);
		expect(await change(administrator, null)).toBeNull();
		await expect(claimRun(db, runId, administrator)).rejects.toBeInstanceOf(
			RunClaimForbiddenError,
		);
	});

	it("lets anyone change a run on an unowned instrument", async () => {
		const { runId: unowned } = await upsertInstrumentAndRun(
			db,
			{ ...identity, instrument: "M09999" },
			userId,
		);

		for (const technicianId of [member, outsider, null]) {
			const run = await updateRun(db, unowned, { technicianId }, outsider);

			expect(run.technician?.id ?? null).toBe(technicianId);
		}
	});

	it("lets anyone change a run without an instrument", async () => {
		const { id } = await createRun(db, values());

		for (const technicianId of [member, outsider, null]) {
			const run = await updateRun(db, id, { technicianId }, outsider);

			expect(run.technician?.id ?? null).toBe(technicianId);
		}
	});

	it("lets an outsider rename a run", async () => {
		await setTechnician(member);

		const run = await updateRun(
			db,
			runId,
			{ name: "Renamed", technicianId: undefined },
			outsider,
		);

		expect(run.name).toBe("Renamed");
		expect(run.technician?.id).toBe(member);
	});

	it("checks the technician left by a handover that was in progress", async () => {
		await setTechnician(outsider);

		const holder = database.connect();
		const waiter = database.connect();
		const polling = new AbortController();
		onTestFinished(async () => {
			polling.abort();
			await Promise.all([holder.close(), waiter.close()]);
		});
		const waiterPid = await getBackendPid(waiter.db);

		// The outcome is wrapped, so the transaction does not wait for it.
		const { outcome } = await holder.db.transaction(async (tx) => {
			await tx
				.update(runs)
				.set({ technicianId: member })
				.where(eq(runs.id, runId));

			const outcome = Promise.allSettled([
				updateRun(waiter.db, runId, { technicianId: null }, outsider),
			]);
			await waitForLockWait(db, waiterPid, polling.signal);

			return { outcome };
		});
		const [result] = await outcome;

		expect(result).toMatchObject({
			reason: expect.any(RunTechnicianForbiddenError),
			status: "rejected",
		});
		expect((await getRun(db, runId)).technician?.id).toBe(member);
	});
});

describe("claimRun", () => {
	it("makes the caller the technician of an unclaimed run", async () => {
		const { runId } = await upsertInstrumentAndRun(db, identity, userId);

		const run = await claimRun(db, runId, userId);

		expect(run.technician).toEqual({
			id: userId,
			username: "alice",
			kind: "human",
		});
	});

	it("refuses a run that already has a technician", async () => {
		const other = await seedUser(db, { username: "bob" });
		const { id } = await createRun(db, values({ technicianId: other }));

		await expect(claimRun(db, id, userId)).rejects.toBeInstanceOf(
			RunAlreadyClaimedError,
		);
	});

	it("allows only members of an owning group on an owned instrument", async () => {
		const outsider = await seedUser(db, { username: "bob" });
		const bench = await seedGroup(db, { name: "bench" });
		await addToGroup(db, userId, bench);
		const { instrumentId, runId } = await upsertInstrumentAndRun(
			db,
			identity,
			userId,
		);
		await updateInstrument(db, instrumentId, { groups: [bench] });

		await expect(claimRun(db, runId, outsider)).rejects.toBeInstanceOf(
			RunClaimForbiddenError,
		);
		expect((await claimRun(db, runId, userId)).technician?.id).toBe(userId);
	});
});

describe("listRunsForUser", () => {
	it("lists the runs a user is the technician of", async () => {
		const other = await seedUser(db, { username: "bob" });
		await createRun(db, values({ name: "Mine", technicianId: userId }));
		await createRun(db, values({ name: "Theirs", technicianId: other }));
		await createRun(db, values({ name: "Nobody's" }));

		const listed = await listRunsForUser(db, userId);

		expect(listed.map((run) => run.name)).toEqual(["Mine"]);
	});
});
