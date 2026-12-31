import type { UserKind } from "@virtool/contracts";
import { MemoryStorage, type StorageBackend } from "@virtool/storage";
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
import { analyses, analysisFiles } from "../db/schema/analyses";
import { groups, userGroups } from "../db/schema/groups";
import { indexes } from "../db/schema/indexes";
import { instruments } from "../db/schema/instruments";
import { jobs } from "../db/schema/jobs";
import { labels } from "../db/schema/labels";
import { legacyReferences } from "../db/schema/references";
import { runs } from "../db/schema/runs";
import {
	legacySampleLabels,
	legacySampleSubtractions,
	legacySamples,
	sampleReads,
} from "../db/schema/samples";
import { subtractions } from "../db/schema/subtractions";
import { uploads } from "../db/schema/uploads";
import { users } from "../db/schema/users";
import { sampleViews } from "../db/schema/views";
import { createTestDatabase, type TestDatabase } from "../db/test/fixtures";
import { addToGroup, seedGroup } from "../groups/test/fixtures";
import { seedIndex, seedReference } from "../indexes/test/fixtures";
import { updateInstrument } from "../instruments/data";
import {
	createRun,
	type RunIdentity,
	upsertInstrumentAndRun,
} from "../runs/data";
import { testLogger } from "../test/logger";
import {
	lockUnclaimedUploads,
	UploadNotFoundError,
	UploadReservedError,
} from "../uploads/data";
import {
	type CreateSampleValues,
	checkSampleRight,
	countUnreadableRunSamples,
	createSample,
	deleteSample,
	finalizeSample,
	findRecentlyViewedSamples,
	findSamples,
	getSample,
	getSampleReadDownload,
	getSampleUploads,
	hasSampleRight,
	listSampleGroups,
	recordSampleView,
	resolveSampleActor,
	type SampleActor,
	SampleFileDuplicateError,
	SampleGroupNotFoundError,
	SampleInstrumentForbiddenError,
	SampleLabelsNotFoundError,
	SampleNameConflictError,
	SampleNotFoundError,
	SampleRunNotFoundError,
	sampleReadableFilter,
	updateSample,
	updateSampleRights,
} from "./data";

let database: TestDatabase;
let db: Db;
let ownerId: number;
let referenceId: number;
let indexId: number;

beforeAll(async () => {
	database = await createTestDatabase();
	db = database.db;
}, 60_000);

afterAll(async () => {
	await database.drop();
});

beforeEach(async () => {
	await db.delete(sampleViews);
	await db.delete(analyses);
	await db.delete(indexes);
	await db.delete(legacyReferences);
	await db.delete(legacySampleLabels);
	await db.delete(legacySampleSubtractions);
	await db.delete(sampleReads);
	await db.delete(legacySamples);
	await db.delete(runs);
	await db.delete(instruments);
	await db.delete(jobs);
	await db.delete(labels);
	await db.delete(subtractions);
	await db.delete(uploads);
	await db.delete(userGroups);
	await db.delete(groups);
	await db.delete(users);

	ownerId = await seedUser(db, { username: "owner" });
	referenceId = await seedReference(db, ownerId);
	indexId = await seedIndex(db, { referenceId, userId: ownerId, version: 1 });
});

async function seedSample(
	overrides: Partial<typeof legacySamples.$inferInsert> = {},
): Promise<number> {
	return takeFirstOrThrow(
		await db
			.insert(legacySamples)
			.values({
				name: "Sample",
				library_type: "normal",
				created_at: new Date(),
				user_id: ownerId,
				...overrides,
			})
			.returning({ id: legacySamples.id }),
	).id;
}

async function seedAnalysis(
	overrides: Partial<typeof analyses.$inferInsert> = {},
): Promise<number> {
	const now = new Date();

	return takeFirstOrThrow(
		await db
			.insert(analyses)
			.values({
				created_at: now,
				updated_at: now,
				index_id: indexId,
				user_id: ownerId,
				workflow: "nuvs",
				ready: false,
				...overrides,
			})
			.returning({ id: analyses.id }),
	).id;
}

async function seedSampleView(
	userId: number,
	sampleId: number,
	viewedAt: Date,
): Promise<void> {
	await db
		.insert(sampleViews)
		.values({ user_id: userId, sample_id: sampleId, viewed_at: viewedAt });
}

async function seedLabel(name: string): Promise<number> {
	return takeFirstOrThrow(
		await db
			.insert(labels)
			.values({ name, color: "#000000", description: "" })
			.returning({ id: labels.id }),
	).id;
}

async function seedSubtraction(name: string): Promise<number> {
	return takeFirstOrThrow(
		await db
			.insert(subtractions)
			.values({ name, user_id: ownerId })
			.returning({ id: subtractions.id }),
	).id;
}

async function seedUpload(): Promise<number> {
	return takeFirstOrThrow(
		await db
			.insert(uploads)
			.values({
				createdAt: new Date(),
				name: "reads.fq.gz",
				nameOnDisk: `disk-${Math.random()}`,
				state: "ready",
				type: "reads",
				ready: true,
				userId: ownerId,
			})
			.returning({ id: uploads.id }),
	).id;
}

const adminActor: SampleActor = { userId: 999, groupIds: [], isAdmin: true };

async function seedJob(): Promise<number> {
	return takeFirstOrThrow(
		await db
			.insert(jobs)
			.values({
				created_at: new Date(),
				state: "running",
				user_id: ownerId,
				workflow: "create_sample",
			})
			.returning({ id: jobs.id }),
	).id;
}

// A pending read has a row and no file, so it has no storage key.
async function seedPendingRead(
	sampleId: number,
	name: string,
	upload: number | null = null,
): Promise<void> {
	await db.insert(sampleReads).values({
		sample: String(sampleId),
		sample_id: sampleId,
		name,
		name_on_disk: name,
		upload,
	});
}

describe("hasSampleRight", () => {
	const row = {
		all_read: false,
		all_write: false,
		group_read: false,
		group_write: false,
		group_id: 5,
		user_id: 1,
	};

	it("grants an administrator every right", () => {
		const actor: SampleActor = { userId: 2, groupIds: [], isAdmin: true };
		expect(hasSampleRight(row, actor, "read")).toBe(true);
		expect(hasSampleRight(row, actor, "write")).toBe(true);
	});

	it("grants the owner every right", () => {
		const actor: SampleActor = { userId: 1, groupIds: [], isAdmin: false };
		expect(hasSampleRight(row, actor, "read")).toBe(true);
		expect(hasSampleRight(row, actor, "write")).toBe(true);
	});

	it("grants everyone read when all_read is set", () => {
		const actor: SampleActor = { userId: 2, groupIds: [], isAdmin: false };
		expect(hasSampleRight({ ...row, all_read: true }, actor, "read")).toBe(
			true,
		);
		expect(hasSampleRight({ ...row, all_read: true }, actor, "write")).toBe(
			false,
		);
	});

	it("grants a group member read only through group_read", () => {
		const member: SampleActor = { userId: 2, groupIds: [5], isAdmin: false };
		const outsider: SampleActor = { userId: 2, groupIds: [6], isAdmin: false };
		const groupReadable = { ...row, group_read: true };
		expect(hasSampleRight(groupReadable, member, "read")).toBe(true);
		expect(hasSampleRight(groupReadable, outsider, "read")).toBe(false);
	});

	it("denies a non-owner, non-member with no world rights", () => {
		const actor: SampleActor = { userId: 2, groupIds: [], isAdmin: false };
		expect(hasSampleRight(row, actor, "read")).toBe(false);
	});
});

describe("checkSampleRight", () => {
	it("allows a lookup for a nonexistent sample so the fetch 404s", async () => {
		const actor = await resolveSampleActor(db, ownerId);
		expect(await checkSampleRight(db, 123456, actor, "read")).toBe(true);
	});

	it("denies a non-owner without world or group rights", async () => {
		const sampleId = await seedSample({ all_read: false });
		const other = await seedUser(db, { username: "other" });
		const actor = await resolveSampleActor(db, other);
		expect(await checkSampleRight(db, sampleId, actor, "read")).toBe(false);
	});
});

describe("findSamples", () => {
	const options = {
		page: 1,
		perPage: 25,
		term: "",
		labels: [],
		users: [],
		workflows: [],
		groups: [],
		createdAfter: null,
		createdBefore: null,
	};

	it("scopes a non-admin to their own, world-readable, and group-readable samples", async () => {
		const groupId = await seedGroup(db, { name: "techs" });
		const other = await seedUser(db, { username: "other" });
		await addToGroup(db, other, groupId);

		const own = await seedSample({ user_id: other, name: "Own" });
		const world = await seedSample({
			user_id: ownerId,
			all_read: true,
			name: "World",
		});
		const groupReadable = await seedSample({
			user_id: ownerId,
			group_id: groupId,
			group_read: true,
			name: "Group",
		});
		await seedSample({ user_id: ownerId, name: "Hidden" });

		const actor = await resolveSampleActor(db, other);
		const result = await findSamples(db, options, actor);

		expect(new Set(result.items.map((s) => s.id))).toEqual(
			new Set([own, world, groupReadable]),
		);
	});

	it("narrows to the samples of a run", async () => {
		const { runId } = await upsertInstrumentAndRun(
			db,
			{ flowcell: "000000000-ABCDE", instrument: "M00123", runNumber: 42 },
			ownerId,
		);
		const inRun = await seedSample({ name: "In run", run_id: runId });
		await seedSample({ name: "Elsewhere" });

		const result = await findSamples(db, { ...options, runId }, adminActor);

		expect(result.items.map((sample) => sample.id)).toEqual([inRun]);
	});

	it("returns every sample for an administrator", async () => {
		await seedSample({ name: "A" });
		await seedSample({ name: "B" });

		const result = await findSamples(db, options, adminActor);

		expect(result.items).toHaveLength(2);
	});

	it.each<UserKind>(["human", "service", "system", "unknown"])(
		"gives a %s owner its kind",
		async (kind) => {
			const userId = await seedUser(db, { kind, username: `${kind}-owner` });
			await seedSample({ user_id: userId });

			const result = await findSamples(db, options, adminActor);

			expect(result.items[0]?.user).toEqual({
				id: userId,
				username: `${kind}-owner`,
				kind,
			});
		},
	);

	it("leaves samples the caller cannot read out of both counts", async () => {
		await seedSample({ user_id: ownerId, name: "Mine" });
		const stranger = await seedUser(db, { username: "stranger" });
		await seedSample({ user_id: stranger, name: "Theirs" });

		const actor = await resolveSampleActor(db, ownerId);
		const result = await findSamples(db, options, actor);

		expect(result.totalCount).toBe(1);
		expect(result.foundCount).toBe(1);
	});

	it("narrows the found count by the search term, leaving totalCount whole", async () => {
		await seedSample({ user_id: ownerId, name: "Apple" });
		await seedSample({ user_id: ownerId, name: "Banana" });

		const actor = await resolveSampleActor(db, ownerId);
		const result = await findSamples(db, { ...options, term: "app" }, actor);

		expect(result.totalCount).toBe(2);
		expect(result.foundCount).toBe(1);
	});

	it("filters by a case-insensitive name substring", async () => {
		await seedSample({ name: "Apple" });
		await seedSample({ name: "Banana" });

		const result = await findSamples(
			db,
			{ ...options, term: "app" },
			adminActor,
		);

		expect(result.items.map((s) => s.name)).toEqual(["Apple"]);
	});

	it("filters by owner", async () => {
		const other = await seedUser(db, { username: "other" });
		await seedSample({ user_id: ownerId, name: "Mine" });
		await seedSample({ user_id: other, name: "Theirs" });

		const result = await findSamples(
			db,
			{ ...options, users: [other] },
			adminActor,
		);

		expect(result.items.map((s) => s.name)).toEqual(["Theirs"]);
	});

	it("filters by group", async () => {
		const groupId = await seedGroup(db, { name: "techs" });
		await seedSample({ group_id: groupId, name: "Grouped" });
		await seedSample({ name: "Ungrouped" });

		const result = await findSamples(
			db,
			{ ...options, groups: [groupId] },
			adminActor,
		);

		expect(result.items.map((s) => s.name)).toEqual(["Grouped"]);
	});

	it("filters by a half-open created range", async () => {
		await seedSample({
			name: "Before",
			created_at: new Date("2026-07-31T23:59:59.999Z"),
		});
		const first = await seedSample({
			name: "First",
			created_at: new Date("2026-08-01T00:00:00.000Z"),
		});
		const last = await seedSample({
			name: "Last",
			created_at: new Date("2026-08-31T23:59:59.999Z"),
		});
		await seedSample({
			name: "After",
			created_at: new Date("2026-09-01T00:00:00.000Z"),
		});

		const result = await findSamples(
			db,
			{
				...options,
				createdAfter: new Date("2026-08-01T00:00:00.000Z"),
				createdBefore: new Date("2026-09-01T00:00:00.000Z"),
			},
			adminActor,
		);

		expect(new Set(result.items.map((s) => s.id))).toEqual(
			new Set([first, last]),
		);
		expect(result.foundCount).toBe(2);
	});

	it("applies either created bound on its own", async () => {
		const early = await seedSample({
			name: "Early",
			created_at: new Date("2026-01-15T00:00:00.000Z"),
		});
		const late = await seedSample({
			name: "Late",
			created_at: new Date("2026-11-15T00:00:00.000Z"),
		});

		const after = await findSamples(
			db,
			{ ...options, createdAfter: new Date("2026-06-01T00:00:00.000Z") },
			adminActor,
		);
		const before = await findSamples(
			db,
			{ ...options, createdBefore: new Date("2026-06-01T00:00:00.000Z") },
			adminActor,
		);

		expect(after.items.map((s) => s.id)).toEqual([late]);
		expect(before.items.map((s) => s.id)).toEqual([early]);
	});

	it("filters by label", async () => {
		const labelId = await seedLabel("important");
		const labelled = await seedSample({ name: "Labelled" });
		await seedSample({ name: "Plain" });
		await db
			.insert(legacySampleLabels)
			.values({ sample_id: labelled, label_id: labelId });

		const result = await findSamples(
			db,
			{ ...options, labels: [labelId] },
			adminActor,
		);

		expect(result.items.map((s) => s.id)).toEqual([labelled]);
	});

	describe("sorting", () => {
		it("defaults to newest first", async () => {
			const older = await seedSample({
				name: "Older",
				created_at: new Date("2026-01-01T00:00:00.000Z"),
			});
			const newer = await seedSample({
				name: "Newer",
				created_at: new Date("2026-02-01T00:00:00.000Z"),
			});

			const result = await findSamples(db, options, adminActor);

			expect(result.items.map((s) => s.id)).toEqual([newer, older]);
		});

		it("sorts by name in each direction", async () => {
			const apple = await seedSample({ name: "Apple" });
			const cherry = await seedSample({ name: "Cherry" });
			const banana = await seedSample({ name: "Banana" });

			const ascending = await findSamples(
				db,
				{ ...options, sort: { direction: "ascending", field: "name" } },
				adminActor,
			);
			const descending = await findSamples(
				db,
				{ ...options, sort: { direction: "descending", field: "name" } },
				adminActor,
			);

			expect(ascending.items.map((s) => s.id)).toEqual([apple, banana, cherry]);
			expect(descending.items.map((s) => s.id)).toEqual([
				cherry,
				banana,
				apple,
			]);
		});

		it("sorts by the owner's username", async () => {
			const amelia = await seedUser(db, { username: "amelia" });
			const zoe = await seedUser(db, { username: "zoe" });
			const byZoe = await seedSample({ name: "Z", user_id: zoe });
			const byAmelia = await seedSample({ name: "A", user_id: amelia });

			const result = await findSamples(
				db,
				{ ...options, sort: { direction: "ascending", field: "user" } },
				adminActor,
			);

			expect(result.items.map((s) => s.id)).toEqual([byAmelia, byZoe]);
		});

		// Offset pagination over a tied ordering can repeat or skip rows between
		// pages, so the primary key has to break the ties the sorted column leaves.
		it("breaks ties on a sorted column with the id", async () => {
			const created_at = new Date("2026-03-01T00:00:00.000Z");
			const ids = [
				await seedSample({ name: "First", created_at }),
				await seedSample({ name: "Second", created_at }),
				await seedSample({ name: "Third", created_at }),
			];

			const result = await findSamples(
				db,
				{
					...options,
					sort: { direction: "descending", field: "createdAt" },
				},
				adminActor,
			);

			expect(result.items.map((s) => s.id)).toEqual([...ids].reverse());
		});
	});
});

describe("workflow tags and filtering", () => {
	it("derives tags from a sample's analyses", async () => {
		const readyNuvs = await seedSample({ name: "Ready" });
		await seedAnalysis({ sample_id: readyNuvs, workflow: "nuvs", ready: true });

		const pendingPatho = await seedSample({ name: "Pending" });
		await seedAnalysis({
			sample_id: pendingPatho,
			workflow: "pathoscope",
			ready: false,
		});

		const noneSample = await seedSample({ name: "None" });

		const result = await findSamples(
			db,
			{
				page: 1,
				perPage: 25,
				term: "",
				labels: [],
				users: [],
				workflows: [],
				groups: [],
				createdAfter: null,
				createdBefore: null,
			},
			adminActor,
		);
		const byId = new Map(result.items.map((s) => [s.id, s]));

		expect(byId.get(readyNuvs)?.nuvs).toBe(true);
		expect(byId.get(readyNuvs)?.workflows.nuvs).toBe("complete");
		expect(byId.get(pendingPatho)?.pathoscope).toBe("ip");
		expect(byId.get(pendingPatho)?.workflows.pathoscope).toBe("pending");
		expect(byId.get(noneSample)?.nuvs).toBe(false);
		expect(byId.get(noneSample)?.workflows.nuvs).toBe("none");
	});

	it("filters by a workflow:condition pair", async () => {
		const ready = await seedSample({ name: "Ready" });
		await seedAnalysis({ sample_id: ready, workflow: "nuvs", ready: true });
		await seedSample({ name: "NoAnalyses" });

		const result = await findSamples(
			db,
			{
				page: 1,
				perPage: 25,
				term: "",
				labels: [],
				users: [],
				workflows: ["nuvs:ready"],
				groups: [],
				createdAfter: null,
				createdBefore: null,
			},
			adminActor,
		);

		expect(result.items.map((s) => s.id)).toEqual([ready]);
	});

	it("drops unrecognized workflow filters rather than matching everything", async () => {
		await seedSample({ name: "A" });
		await seedSample({ name: "B" });

		const result = await findSamples(
			db,
			{
				page: 1,
				perPage: 25,
				term: "",
				labels: [],
				users: [],
				workflows: ["bogus:none"],
				groups: [],
				createdAfter: null,
				createdBefore: null,
			},
			adminActor,
		);

		expect(result.items).toHaveLength(2);
	});
});

describe("getSample", () => {
	it("returns the full sample shape", async () => {
		const groupId = await seedGroup(db, { name: "g" });
		const labelId = await seedLabel("lab");
		const subtractionId = await seedSubtraction("sub");
		const sampleId = await seedSample({
			name: "Full",
			group_id: groupId,
			quality: { count: 1 } as never,
		});

		await db
			.insert(legacySampleLabels)
			.values({ sample_id: sampleId, label_id: labelId });
		await db
			.insert(legacySampleSubtractions)
			.values({ sample_id: sampleId, subtraction_id: subtractionId });
		await db.insert(sampleReads).values([
			{
				sample: String(sampleId),
				sample_id: sampleId,
				name: "reads_1.fq.gz",
				name_on_disk: "reads_1.fq.gz",
				storage_key: `samples/${sampleId}/reads_1`,
			},
			{
				sample: String(sampleId),
				sample_id: sampleId,
				name: "reads_2.fq.gz",
				name_on_disk: "reads_2.fq.gz",
				storage_key: `samples/${sampleId}/reads_2`,
			},
		]);

		const sample = await getSample(db, sampleId);

		expect(sample.labels.map((l) => l.id)).toEqual([labelId]);
		expect(sample.subtractions.map((s) => s.id)).toEqual([subtractionId]);
		expect(sample.group?.id).toBe(groupId);
		expect(sample.quality).toEqual({ count: 1 });
		expect(sample.reads).toHaveLength(2);
		expect(sample.paired).toBe(true);
		expect(sample.user.id).toBe(ownerId);
	});

	it("loads reads and artifacts keyed by the legacy storage id", async () => {
		const sampleId = await seedSample({ legacy_id: "abc123" });

		// A legacy row is keyed only by the text `sample` storage id, with
		// `sample_id` left null.
		await db.insert(sampleReads).values({
			sample: "abc123",
			sample_id: null,
			name: "reads_1.fq.gz",
			name_on_disk: "reads_1.fq.gz",
			// Backfilled with the key the row's object already lived under.
			storage_key: "samples/abc123/reads_1.fq.gz",
		});

		const sample = await getSample(db, sampleId);

		expect(sample.reads.map((r) => r.name)).toEqual(["reads_1.fq.gz"]);
	});

	it("leaves out a pending read", async () => {
		const sampleId = await seedSample();

		await db.insert(sampleReads).values({
			sample: String(sampleId),
			sample_id: sampleId,
			name: "reads_1.fq.gz",
			name_on_disk: "reads_1.fq.gz",
			storage_key: `samples/${sampleId}/reads_1`,
		});
		await seedPendingRead(sampleId, "reads_2.fq.gz");

		const sample = await getSample(db, sampleId);

		expect(sample.reads.map((r) => r.name)).toEqual(["reads_1.fq.gz"]);
	});

	it("throws when the sample does not exist", async () => {
		await expect(getSample(db, 123456)).rejects.toBeInstanceOf(
			SampleNotFoundError,
		);
	});

	it("gives the owner's kind", async () => {
		const userId = await seedUser(db, { kind: "service", username: "service" });
		const sampleId = await seedSample({ user_id: userId });

		const sample = await getSample(db, sampleId);

		expect(sample.user).toEqual({
			id: userId,
			username: "service",
			kind: "service",
		});
	});
});

describe("createSample", () => {
	function values(
		overrides: Partial<CreateSampleValues> = {},
	): CreateSampleValues {
		return {
			name: "New Sample",
			host: "",
			isolate: "",
			locale: "",
			notes: "",
			libraryType: "normal",
			group: null,
			subtractions: [],
			labels: [],
			files: [],
			userId: ownerId,
			...overrides,
		};
	}

	it("creates a pending job", async () => {
		const first = await seedUpload();
		const second = await seedUpload();

		const sample = await createSample(db, values({ files: [first, second] }));

		// `paired` is derived from the reads on read, which are not uploaded until
		// the job runs, so the stored column is what create sets from the file count.
		const [row] = await db
			.select({ paired: legacySamples.paired })
			.from(legacySamples)
			.where(eq(legacySamples.id, sample.id));
		expect(row?.paired).toBe(true);

		const [job] = await db
			.select()
			.from(jobs)
			.where(eq(jobs.id, sample.job?.id ?? 0));
		expect(job?.workflow).toBe("create_sample");
		expect(job?.state).toBe("pending");
	});

	it("creates a pending read for each upload", async () => {
		// The second upload has the lower id, so id order would fail.
		const second = await seedUpload();
		const first = await seedUpload();

		const sample = await createSample(db, values({ files: [first, second] }));

		expect(sample.reads).toEqual([]);

		const reads = await db
			.select()
			.from(sampleReads)
			.where(eq(sampleReads.sample_id, sample.id))
			.orderBy(sampleReads.name);
		expect(reads).toMatchObject([
			{ name: "reads_1.fq.gz", storage_key: null, upload: first },
			{ name: "reads_2.fq.gz", storage_key: null, upload: second },
		]);
	});

	it("links the sample to a run", async () => {
		const file = await seedUpload();
		const run = await createRun(db, {
			autoCreate: false,
			entries: [],
			groupId: null,
			libraryType: "normal",
			name: "Run",
			technicianId: null,
			userId: ownerId,
		});

		const sample = await createSample(
			db,
			values({ files: [file], runId: run.id }),
		);

		const [row] = await db
			.select({ runId: legacySamples.run_id })
			.from(legacySamples)
			.where(eq(legacySamples.id, sample.id));
		expect(row?.runId).toBe(run.id);
	});

	describe("with uploads from a detected run", () => {
		const IDENTITY = {
			flowcell: "000000000-ABCDE",
			instrument: "M00123",
			runNumber: 42,
		};

		async function seedDetectedUpload(
			identity: RunIdentity = IDENTITY,
		): Promise<{ id: number; instrumentId: number; runId: number }> {
			const id = await seedUpload();
			await db
				.update(uploads)
				.set({
					headerFlowcell: identity.flowcell,
					headerInstrument: identity.instrument,
					headerLane: 1,
					headerRunNumber: identity.runNumber,
				})
				.where(eq(uploads.id, id));

			return { id, ...(await upsertInstrumentAndRun(db, identity, ownerId)) };
		}

		async function getRunId(sampleId: number) {
			const [row] = await db
				.select({ runId: legacySamples.run_id })
				.from(legacySamples)
				.where(eq(legacySamples.id, sampleId));
			return row?.runId;
		}

		it("attaches the run that both uploads share", async () => {
			const first = await seedDetectedUpload();
			const second = await seedDetectedUpload();

			const sample = await createSample(
				db,
				values({ files: [first.id, second.id] }),
			);

			expect(await getRunId(sample.id)).toBe(first.runId);
			expect(sample.run).toEqual({
				id: first.runId,
				name: "M00123_42_000000000-ABCDE",
			});
		});

		it("attaches no run when the uploads are from different runs", async () => {
			const first = await seedDetectedUpload();
			const second = await seedDetectedUpload({ ...IDENTITY, runNumber: 43 });

			const sample = await createSample(
				db,
				values({ files: [first.id, second.id] }),
			);

			expect(await getRunId(sample.id)).toBeNull();
		});

		it("attaches no run when only one upload has one", async () => {
			const first = await seedDetectedUpload();
			const second = await seedUpload();

			const sample = await createSample(
				db,
				values({ files: [first.id, second] }),
			);

			expect(await getRunId(sample.id)).toBeNull();
		});

		it("keeps an explicit null run", async () => {
			const { id } = await seedDetectedUpload();

			const sample = await createSample(
				db,
				values({ files: [id], runId: null }),
			);

			expect(await getRunId(sample.id)).toBeNull();
		});

		it("requires membership of a group that owns the instrument", async () => {
			const open = await seedUpload();
			const { id, instrumentId } = await seedDetectedUpload();
			const groupId = await seedGroup(db);
			await updateInstrument(db, instrumentId, { groups: [groupId] });

			await expect(
				createSample(db, values({ files: [open, id] })),
			).rejects.toBeInstanceOf(SampleInstrumentForbiddenError);
			expect(await db.select().from(jobs)).toHaveLength(0);

			await addToGroup(db, ownerId, groupId);

			await expect(
				createSample(db, values({ files: [open, id] })),
			).resolves.toMatchObject({ name: "New Sample" });
		});
	});

	it("rejects a run that does not exist", async () => {
		const file = await seedUpload();

		await expect(
			createSample(db, values({ files: [file], runId: 987654 })),
		).rejects.toBeInstanceOf(SampleRunNotFoundError);
	});

	it("inserts the label and subtraction join rows", async () => {
		const file = await seedUpload();
		const labelId = await seedLabel("lab");
		const subtractionId = await seedSubtraction("sub");

		const sample = await createSample(
			db,
			values({
				files: [file],
				labels: [labelId],
				subtractions: [subtractionId],
			}),
		);

		expect(sample.labels.map((l) => l.id)).toEqual([labelId]);
		expect(sample.subtractions.map((s) => s.id)).toEqual([subtractionId]);
	});

	it("rejects a duplicate name", async () => {
		await seedSample({ name: "Taken" });
		await expect(
			createSample(db, values({ name: "Taken" })),
		).rejects.toBeInstanceOf(SampleNameConflictError);
	});

	it("allows only one of two concurrent creates with the same name", async () => {
		const connection = database.connect();
		onTestFinished(connection.close);

		const results = await Promise.allSettled([
			createSample(db, values({ name: "Contended" })),
			createSample(connection.db, values({ name: "Contended" })),
		]);

		expect(
			results.filter((result) => result.status === "fulfilled"),
		).toHaveLength(1);
		expect(
			results.filter((result) => result.status === "rejected"),
		).toMatchObject([{ reason: expect.any(SampleNameConflictError) }]);
		expect(
			await db
				.select({ id: legacySamples.id })
				.from(legacySamples)
				.where(eq(legacySamples.name, "Contended")),
		).toHaveLength(1);
	});

	it("rejects a duplicated upload", async () => {
		const file = await seedUpload();
		await expect(
			createSample(db, values({ files: [file, file] })),
		).rejects.toBeInstanceOf(SampleFileDuplicateError);
	});

	it("rejects an upload another sample claims", async () => {
		const file = await seedUpload();
		await createSample(db, values({ name: "First", files: [file] }));

		await expect(
			createSample(db, values({ name: "Second", files: [file] })),
		).rejects.toBeInstanceOf(UploadReservedError);
	});

	it("allows only one of two concurrent creates to claim an upload", async () => {
		const file = await seedUpload();
		const connection = database.connect();
		onTestFinished(connection.close);

		const results = await Promise.allSettled([
			createSample(db, values({ name: "First", files: [file] })),
			createSample(connection.db, values({ name: "Second", files: [file] })),
		]);

		expect(
			results.filter((result) => result.status === "rejected"),
		).toMatchObject([{ reason: expect.any(UploadReservedError) }]);
		expect(
			await db
				.select({ id: sampleReads.id })
				.from(sampleReads)
				.where(eq(sampleReads.upload, file)),
		).toHaveLength(1);
	});

	it("rejects a missing label", async () => {
		const file = await seedUpload();
		await expect(
			createSample(db, values({ files: [file], labels: [987654] })),
		).rejects.toBeInstanceOf(SampleLabelsNotFoundError);
	});

	it("rejects a file that is not a visible reads upload", async () => {
		const reference = takeFirstOrThrow(
			await db
				.insert(uploads)
				.values({
					createdAt: new Date(),
					name: "ref.fa.gz",
					nameOnDisk: `disk-ref-${Math.random()}`,
					state: "ready",
					type: "reference",
					ready: true,
					userId: ownerId,
				})
				.returning({ id: uploads.id }),
		).id;

		await expect(
			createSample(db, values({ files: [reference] })),
		).rejects.toBeInstanceOf(UploadNotFoundError);
	});

	it("rejects an unfinished reads upload", async () => {
		const pending = takeFirstOrThrow(
			await db
				.insert(uploads)
				.values({
					createdAt: new Date(),
					name: "reads.fq.gz",
					nameOnDisk: `disk-pending-${Math.random()}`,
					state: "uploading",
					type: "reads",
					ready: false,
					userId: ownerId,
				})
				.returning({ id: uploads.id }),
		).id;

		await expect(
			createSample(db, values({ files: [pending] })),
		).rejects.toBeInstanceOf(UploadNotFoundError);
	});
});

describe("updateSample", () => {
	it("updates scalars and replaces the label set", async () => {
		const first = await seedLabel("first");
		const second = await seedLabel("second");
		const sampleId = await seedSample({ name: "Old" });
		await db
			.insert(legacySampleLabels)
			.values({ sample_id: sampleId, label_id: first });

		const sample = await updateSample(db, sampleId, {
			name: "New",
			labels: [second],
		});

		expect(sample.name).toBe("New");
		expect(sample.labels.map((l) => l.id)).toEqual([second]);
	});

	it("allows renaming a sample to its own name", async () => {
		const sampleId = await seedSample({ name: "Same" });
		const sample = await updateSample(db, sampleId, { name: "Same" });
		expect(sample.name).toBe("Same");
	});

	it("rejects a name already used by another sample", async () => {
		await seedSample({ name: "Taken" });
		const sampleId = await seedSample({ name: "Mine" });
		await expect(
			updateSample(db, sampleId, { name: "Taken" }),
		).rejects.toBeInstanceOf(SampleNameConflictError);
	});

	it("allows only one of two concurrent renames to the same name", async () => {
		const first = await seedSample({ name: "First" });
		const second = await seedSample({ name: "Second" });
		const connection = database.connect();
		onTestFinished(connection.close);

		const results = await Promise.allSettled([
			updateSample(db, first, { name: "Contended" }),
			updateSample(connection.db, second, { name: "Contended" }),
		]);

		expect(
			results.filter((result) => result.status === "fulfilled"),
		).toHaveLength(1);
		expect(
			results.filter((result) => result.status === "rejected"),
		).toMatchObject([{ reason: expect.any(SampleNameConflictError) }]);
		expect(
			await db
				.select({ id: legacySamples.id })
				.from(legacySamples)
				.where(eq(legacySamples.name, "Contended")),
		).toHaveLength(1);
	});

	it("throws when the sample does not exist", async () => {
		await expect(
			updateSample(db, 123456, { name: "x" }),
		).rejects.toBeInstanceOf(SampleNotFoundError);
	});
});

describe("getSampleUploads", () => {
	it("resolves uploads in the order of their reads", async () => {
		// The second upload has the lower id, so id order would fail.
		const second = await seedUpload();
		const first = await seedUpload();

		const sampleId = await seedSample();
		await seedPendingRead(sampleId, "reads_2.fq.gz", second);
		await seedPendingRead(sampleId, "reads_1.fq.gz", first);

		const rows = await getSampleUploads(db, sampleId);

		expect(rows.map((row) => row.id)).toEqual([first, second]);
	});
});

describe("getSampleReadDownload", () => {
	it("refuses a pending read", async () => {
		const sampleId = await seedSample();
		await seedPendingRead(sampleId, "reads_1.fq.gz");

		expect(await getSampleReadDownload(db, sampleId, "reads_1.fq.gz")).toBe(
			null,
		);
	});
});

describe("finalizeSample", () => {
	const quality = { count: 1 } as never;

	it("completes a pending read and inserts a missing one", async () => {
		const jobId = await seedJob();
		const sampleId = await seedSample({ job_id: jobId, paired: true });
		const uploadId = await seedUpload();

		await seedPendingRead(sampleId, "reads_1.fq.gz", uploadId);

		const sample = await finalizeSample(
			db,
			new MemoryStorage(),
			testLogger,
			sampleId,
			jobId,
			{
				quality,
				files: [
					{ name: "reads_1.fq.gz", size: 10, storageKey: "samples/r1" },
					{ name: "reads_2.fq.gz", size: 20, storageKey: "samples/r2" },
				],
			},
		);

		expect(sample.ready).toBe(true);

		const rows = await db
			.select({
				name: sampleReads.name,
				size: sampleReads.size,
				storageKey: sampleReads.storage_key,
				upload: sampleReads.upload,
			})
			.from(sampleReads)
			.where(eq(sampleReads.sample_id, sampleId))
			.orderBy(sampleReads.name);

		expect(rows).toEqual([
			{
				name: "reads_1.fq.gz",
				size: 10,
				storageKey: "samples/r1",
				upload: uploadId,
			},
			{
				name: "reads_2.fq.gz",
				size: 20,
				storageKey: "samples/r2",
				upload: null,
			},
		]);
	});

	it("keeps and deletes the upload a pending read already names", async () => {
		const jobId = await seedJob();
		const sampleId = await seedSample({ job_id: jobId });
		const uploadId = await seedUpload();

		await seedPendingRead(sampleId, "reads_1.fq.gz", uploadId);

		await finalizeSample(db, new MemoryStorage(), testLogger, sampleId, jobId, {
			quality,
			files: [{ name: "reads_1.fq.gz", size: 10, storageKey: "samples/r1" }],
		});

		const rows = await db
			.select({
				storageKey: sampleReads.storage_key,
				upload: sampleReads.upload,
			})
			.from(sampleReads)
			.where(eq(sampleReads.sample_id, sampleId));

		expect(rows).toEqual([{ storageKey: "samples/r1", upload: uploadId }]);

		const [upload] = await db
			.select({ deletedAt: uploads.deletedAt })
			.from(uploads)
			.where(eq(uploads.id, uploadId));
		expect(upload?.deletedAt).not.toBeNull();
	});

	/** Seed a running sample that claims one upload with an object behind it. */
	async function seedClaimed(storage: MemoryStorage) {
		const jobId = await seedJob();
		const sampleId = await seedSample({ job_id: jobId });
		const uploadId = await seedUpload();

		await db
			.update(uploads)
			.set({ storageKey: "uploads/input" })
			.where(eq(uploads.id, uploadId));
		await storage.write(
			"uploads/input",
			(async function* () {
				yield new TextEncoder().encode("x");
			})(),
		);
		await seedPendingRead(sampleId, "reads_1.fq.gz", uploadId);

		return { jobId, sampleId, uploadId };
	}

	const files = [{ name: "reads_1.fq.gz", size: 10, storageKey: "samples/r1" }];

	it("deletes the input object and keeps the upload row without its key", async () => {
		const storage = new MemoryStorage();
		const { jobId, sampleId, uploadId } = await seedClaimed(storage);

		await finalizeSample(db, storage, testLogger, sampleId, jobId, {
			quality,
			files,
		});

		const [upload] = await db
			.select()
			.from(uploads)
			.where(eq(uploads.id, uploadId));

		expect(upload).toMatchObject({
			name: "reads.fq.gz",
			storageKey: null,
		});
		expect(upload?.deletedAt).not.toBeNull();
		await expect(storage.size("uploads/input")).rejects.toThrow();
	});

	it("keeps the upload key when storage refuses the delete", async () => {
		const storage = new MemoryStorage();
		const { jobId, sampleId, uploadId } = await seedClaimed(storage);

		const refusing: StorageBackend = {
			read: (key) => storage.read(key),
			write: (key, data) => storage.write(key, data),
			list: (prefix) => storage.list(prefix),
			size: (key) => storage.size(key),
			delete: async () => {
				throw new Error("bucket refused the delete");
			},
		};

		const sample = await finalizeSample(
			db,
			refusing,
			testLogger,
			sampleId,
			jobId,
			{ quality, files },
		);

		expect(sample.ready).toBe(true);

		const [upload] = await db
			.select()
			.from(uploads)
			.where(eq(uploads.id, uploadId));

		expect(upload).toMatchObject({
			deletedAt: expect.any(Date),
			storageKey: "uploads/input",
		});
	});

	it("loses its upload rows when the finalized sample is deleted", async () => {
		const storage = new MemoryStorage();
		const { jobId, sampleId, uploadId } = await seedClaimed(storage);

		await finalizeSample(db, storage, testLogger, sampleId, jobId, {
			quality,
			files,
		});
		await deleteSample(db, storage, testLogger, sampleId);

		expect(
			await db.select().from(uploads).where(eq(uploads.id, uploadId)),
		).toHaveLength(0);
	});
});

describe("deleteSample", () => {
	it("cascades across the sample's tables and releases its uploads", async () => {
		const uploadId = await seedUpload();
		const sampleId = await seedSample({ name: "Doomed" });

		await db.insert(sampleReads).values({
			upload: uploadId,
			sample: String(sampleId),
			sample_id: sampleId,
			name: "reads_1.fq.gz",
			name_on_disk: "reads_1.fq.gz",
			storage_key: `samples/${sampleId}/reads_1`,
		});
		await seedAnalysis({ sample_id: sampleId, workflow: "nuvs", ready: true });

		const deleted = await deleteSample(
			db,
			new MemoryStorage(),
			testLogger,
			sampleId,
		);
		expect(deleted.id).toBe(sampleId);

		expect(
			await db
				.select()
				.from(legacySamples)
				.where(eq(legacySamples.id, sampleId)),
		).toHaveLength(0);
		expect(
			await db
				.select()
				.from(sampleReads)
				.where(eq(sampleReads.sample_id, sampleId)),
		).toHaveLength(0);
		expect(
			await db.select().from(analyses).where(eq(analyses.sample_id, sampleId)),
		).toHaveLength(0);

		const [upload] = await db
			.select({ deletedAt: uploads.deletedAt })
			.from(uploads)
			.where(eq(uploads.id, uploadId));
		expect(upload).toEqual({ deletedAt: null });
	});

	// Analysis files are reached through the sample's analyses, whose rows go in
	// the same transaction, so their keys have to be collected before the delete
	// or nothing is left to name them.
	it("deletes the objects its rows name, analysis files included", async () => {
		const storage = new MemoryStorage();
		const sampleId = await seedSample({ name: "Doomed" });

		await db.insert(sampleReads).values({
			sample: String(sampleId),
			sample_id: sampleId,
			name: "reads_1.fq.gz",
			name_on_disk: "reads_1.fq.gz",
			storage_key: "samples/reads",
		});

		const analysisId = await seedAnalysis({
			sample_id: sampleId,
			workflow: "nuvs",
			ready: true,
		});

		await db.insert(analysisFiles).values({
			analysis_id: analysisId,
			name: "nuvs.fa",
			storage_key: "analyses/nuvs",
		});

		for (const key of [
			"samples/reads",
			"analyses/nuvs",
			"samples/unrecorded",
		]) {
			await storage.write(
				key,
				(async function* () {
					yield new TextEncoder().encode("x");
				})(),
			);
		}

		await deleteSample(db, storage, testLogger, sampleId);

		const remaining = [];
		for await (const object of storage.list("")) {
			remaining.push(object.key);
		}

		// Only the object no row named survives.
		expect(remaining).toEqual(["samples/unrecorded"]);
	});

	it("deletes a pending read and releases its upload", async () => {
		const uploadId = await seedUpload();
		const sampleId = await seedSample();
		await seedPendingRead(sampleId, "reads_1.fq.gz", uploadId);

		await deleteSample(db, new MemoryStorage(), testLogger, sampleId);

		expect(
			await db
				.select()
				.from(sampleReads)
				.where(eq(sampleReads.sample_id, sampleId)),
		).toHaveLength(0);

		const [upload] = await db
			.select({ deletedAt: uploads.deletedAt })
			.from(uploads)
			.where(eq(uploads.id, uploadId));
		expect(upload).toEqual({ deletedAt: null });

		// The upload can be used for a new sample.
		await lockUnclaimedUploads(db, [uploadId]);
	});

	it("throws when the sample does not exist", async () => {
		await expect(
			deleteSample(db, new MemoryStorage(), testLogger, 123456),
		).rejects.toBeInstanceOf(SampleNotFoundError);
	});
});

describe("updateSampleRights", () => {
	it("sets the rights flags", async () => {
		const sampleId = await seedSample({ name: "Rights" });
		const sample = await updateSampleRights(db, sampleId, {
			allRead: true,
			groupWrite: true,
		});
		expect(sample.allRead).toBe(true);
		expect(sample.groupWrite).toBe(true);
	});

	it("resolves and assigns a group by id", async () => {
		const groupId = await seedGroup(db, { name: "grp" });
		const sampleId = await seedSample({ name: "Rights" });
		const sample = await updateSampleRights(db, sampleId, { group: groupId });
		expect(sample.group?.id).toBe(groupId);
	});

	it("clears the group when passed null", async () => {
		const groupId = await seedGroup(db, { name: "grp" });
		const sampleId = await seedSample({ name: "Rights", group_id: groupId });
		const sample = await updateSampleRights(db, sampleId, { group: null });
		expect(sample.group).toBeNull();
	});

	it("rejects a group that does not exist", async () => {
		const sampleId = await seedSample({ name: "Rights" });
		await expect(
			updateSampleRights(db, sampleId, { group: 987654 }),
		).rejects.toBeInstanceOf(SampleGroupNotFoundError);
	});

	it("throws when the sample does not exist", async () => {
		await expect(
			updateSampleRights(db, 123456, { allRead: true }),
		).rejects.toBeInstanceOf(SampleNotFoundError);
	});
});

describe("countUnreadableRunSamples", () => {
	it("counts what each actor may not read in the run only", async () => {
		const groupId = await seedGroup(db, { name: "techs" });
		const memberId = await seedUser(db, { username: "member" });
		const outsiderId = await seedUser(db, { username: "outsider" });
		const adminId = await seedUser(db, {
			administratorRole: "full",
			username: "admin",
		});
		await addToGroup(db, memberId, groupId);

		const identity = { flowcell: "000000000-ABCDE", instrument: "M00123" };
		const [run, otherRun] = [
			await upsertInstrumentAndRun(db, { ...identity, runNumber: 1 }, ownerId),
			await upsertInstrumentAndRun(db, { ...identity, runNumber: 2 }, ownerId),
		];
		const run_id = run.runId;
		await seedSample({ all_read: true, name: "Open", run_id });
		await seedSample({ name: "No group", run_id });
		await seedSample({ group_read: true, name: "Null group", run_id });
		await seedSample({ group_id: groupId, name: "Group denied", run_id });
		await seedSample({
			group_id: groupId,
			group_read: true,
			name: "Group readable",
			run_id,
		});
		await seedSample({ name: "Other run", run_id: otherRun.runId });
		await seedSample({ name: "No run" });

		const counts = await Promise.all(
			[outsiderId, memberId, ownerId, adminId].map(async (userId) =>
				countUnreadableRunSamples(
					db,
					run_id,
					await resolveSampleActor(db, userId),
				),
			),
		);

		expect(counts).toEqual([4, 3, 0, 0]);
	});
});

describe("sampleReadableFilter", () => {
	it("returns undefined for an administrator", () => {
		expect(sampleReadableFilter(adminActor)).toBeUndefined();
	});

	it("returns a predicate for a non-administrator", () => {
		const actor: SampleActor = { userId: 1, groupIds: [2], isAdmin: false };
		expect(sampleReadableFilter(actor)).toBeDefined();
	});
});

describe("resolveSampleActor", () => {
	it("resolves group membership and the admin flag", async () => {
		const groupId = await seedGroup(db, { name: "g" });
		const adminId = await seedUser(db, {
			username: "admin",
			administratorRole: "full",
		});
		await addToGroup(db, adminId, groupId);

		const actor = await resolveSampleActor(db, adminId);
		expect(actor.isAdmin).toBe(true);
		expect(actor.groupIds).toEqual([groupId]);

		const plain = await resolveSampleActor(db, ownerId);
		expect(plain.isAdmin).toBe(false);
	});
});

describe("recordSampleView", () => {
	it("records a first view", async () => {
		const sampleId = await seedSample({ name: "Viewed" });

		await recordSampleView(db, ownerId, sampleId);

		const rows = await db
			.select()
			.from(sampleViews)
			.where(eq(sampleViews.sample_id, sampleId));

		expect(rows).toHaveLength(1);
		expect(rows[0]?.user_id).toBe(ownerId);
	});

	it("bumps the timestamp of a repeat view instead of inserting a row", async () => {
		const sampleId = await seedSample({ name: "Viewed" });
		const earlier = new Date("2020-01-01T00:00:00.000Z");

		await seedSampleView(ownerId, sampleId, earlier);
		await recordSampleView(db, ownerId, sampleId);

		const rows = await db
			.select()
			.from(sampleViews)
			.where(eq(sampleViews.sample_id, sampleId));

		expect(rows).toHaveLength(1);
		expect(rows[0]?.viewed_at.getTime()).toBeGreaterThan(earlier.getTime());
	});
});

describe("findRecentlyViewedSamples", () => {
	it("returns viewed samples newest first", async () => {
		const older = await seedSample({ name: "Older" });
		const newer = await seedSample({ name: "Newer" });

		await seedSampleView(ownerId, older, new Date("2020-01-01T00:00:00.000Z"));
		await seedSampleView(ownerId, newer, new Date("2020-06-01T00:00:00.000Z"));

		const actor = await resolveSampleActor(db, ownerId);
		const result = await findRecentlyViewedSamples(db, ownerId, 10, actor);

		expect(result.items.map((sample) => sample.name)).toEqual([
			"Newer",
			"Older",
		]);
		expect(result.foundCount).toBe(2);
	});

	it("excludes a sample the viewer may no longer read", async () => {
		const other = await seedUser(db, { username: "other" });
		const hidden = await seedSample({ user_id: ownerId, name: "Hidden" });

		await seedSampleView(other, hidden, new Date("2020-01-01T00:00:00.000Z"));

		const actor = await resolveSampleActor(db, other);
		const result = await findRecentlyViewedSamples(db, other, 10, actor);

		expect(result.items).toHaveLength(0);
		expect(result.foundCount).toBe(0);
	});

	it("scopes the list to the given user's own views", async () => {
		const other = await seedUser(db, { username: "other" });
		const mine = await seedSample({ name: "Mine", all_read: true });
		const theirs = await seedSample({ name: "Theirs", all_read: true });

		await seedSampleView(ownerId, mine, new Date("2020-01-01T00:00:00.000Z"));
		await seedSampleView(other, theirs, new Date("2020-01-01T00:00:00.000Z"));

		const actor = await resolveSampleActor(db, ownerId);
		const result = await findRecentlyViewedSamples(db, ownerId, 10, actor);

		expect(result.items.map((sample) => sample.name)).toEqual(["Mine"]);
	});

	it("limits the page to perPage", async () => {
		const first = await seedSample({ name: "First" });
		const second = await seedSample({ name: "Second" });

		await seedSampleView(ownerId, first, new Date("2020-01-01T00:00:00.000Z"));
		await seedSampleView(ownerId, second, new Date("2020-06-01T00:00:00.000Z"));

		const actor = await resolveSampleActor(db, ownerId);
		const result = await findRecentlyViewedSamples(db, ownerId, 1, actor);

		expect(result.items.map((sample) => sample.name)).toEqual(["Second"]);
		expect(result.foundCount).toBe(2);
	});
});

describe("listSampleGroups", () => {
	it("returns only groups that own a sample, ordered by name", async () => {
		const techs = await seedGroup(db, { name: "techs" });
		const admins = await seedGroup(db, { name: "admins" });
		await seedGroup(db, { name: "unused" });

		await seedSample({ group_id: techs, name: "A" });
		await seedSample({ group_id: admins, name: "B" });
		await seedSample({ name: "Ungrouped" });

		const result = await listSampleGroups(db, adminActor);

		expect(result.map((group) => group.name)).toEqual(["admins", "techs"]);
	});

	it("lists a group once when it owns several samples", async () => {
		const techs = await seedGroup(db, { name: "techs" });
		await seedSample({ group_id: techs, name: "A" });
		await seedSample({ group_id: techs, name: "B" });

		const result = await listSampleGroups(db, adminActor);

		expect(result).toHaveLength(1);
		expect(result[0]?.name).toBe("techs");
	});

	it("omits groups whose samples the actor cannot read", async () => {
		const other = await seedUser(db, { username: "other" });
		const mine = await seedGroup(db, { name: "mine" });
		const theirs = await seedGroup(db, { name: "theirs" });

		await seedSample({ user_id: ownerId, group_id: mine, name: "Mine" });
		await seedSample({ user_id: other, group_id: theirs, name: "Theirs" });

		const actor = await resolveSampleActor(db, ownerId);
		const result = await listSampleGroups(db, actor);

		expect(result.map((group) => group.name)).toEqual(["mine"]);
	});
});
