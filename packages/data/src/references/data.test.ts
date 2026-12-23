import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { seedUser } from "../auth/test/fixtures";
import type { Db, PgClient } from "../db/pg";
import { takeFirstOrThrow } from "../db/rows";
import { groups, userGroups } from "../db/schema/groups";
import { legacyHistory } from "../db/schema/history";
import { indexes } from "../db/schema/indexes";
import { legacyOtus } from "../db/schema/otus";
import {
	legacyReferenceGroups,
	legacyReferences,
	legacyReferenceUsers,
} from "../db/schema/references";
import { settings } from "../db/schema/settings";
import { tasks } from "../db/schema/tasks";
import { uploads } from "../db/schema/uploads";
import { users } from "../db/schema/users";
import { createTestDatabase, type TestDatabase } from "../db/test/fixtures";
import { seedChange, seedIndex, seedOtu } from "../indexes/test/fixtures";
import { collectFrames } from "../test/frames";
import {
	addReferenceGroup,
	addReferenceUser,
	checkReferenceVisibility,
	createReference,
	getReference,
	ReferenceImportUploadNotFoundError,
	ReferenceMemberConflictError,
	removeReferenceGroup,
	removeReferenceUser,
	setReferenceArchived,
	updateReference,
	updateReferenceGroup,
	updateReferenceUser,
} from "./data";

let database: TestDatabase;
let db: Db;
let client: PgClient;

let userId: number;

beforeAll(async () => {
	database = await createTestDatabase();
	db = database.db;
	client = database.client;
}, 60_000);

afterAll(async () => {
	await database.drop();
});

beforeEach(async () => {
	await db.delete(legacyHistory);
	await db.delete(indexes);
	await db.delete(legacyOtus);
	await db.delete(legacyReferenceUsers);
	await db.delete(legacyReferenceGroups);
	await db.delete(legacyReferences);
	await db.delete(tasks);
	await db.delete(uploads);
	await db.delete(userGroups);
	await db.delete(groups);
	await db.delete(users);
	await db.delete(settings);

	userId = await seedUser(db);
});

async function seedReference(): Promise<number> {
	const reference = await createReference(db, {
		name: "Reference",
		description: "",
		organism: "virus",
		userId,
	});

	return reference.id;
}

async function seedUpload(
	overrides: Partial<typeof uploads.$inferInsert> = {},
): Promise<number> {
	return takeFirstOrThrow(
		await db
			.insert(uploads)
			.values({
				createdAt: new Date(),
				name: "reference.json.gz",
				nameOnDisk: `disk-${Math.random()}`,
				ready: true,
				state: overrides.ready === false ? "uploading" : "ready",
				type: "reference",
				userId,
				...overrides,
			})
			.returning({ id: uploads.id }),
	).id;
}

async function seedGroup(): Promise<number> {
	const group = takeFirstOrThrow(
		await db
			.insert(groups)
			.values({ name: "Team", permissions: {} as never })
			.returning({ id: groups.id }),
	);

	return group.id;
}

describe("createReference", () => {
	it("publishes a create frame once the transaction has committed", async () => {
		let referenceId: number | undefined;

		const frames = await collectFrames(client, async () => {
			const reference = await createReference(db, {
				name: "Reference",
				description: "",
				organism: "virus",
				userId,
			});

			referenceId = reference.id;
		});

		expect(frames).toEqual([
			{ domain: "references", resource_id: referenceId, operation: "create" },
		]);
	});

	it("publishes nothing when the clone source is missing", async () => {
		const frames = await collectFrames(client, async () => {
			await expect(
				createReference(db, {
					name: "Clone",
					description: "",
					organism: "",
					cloneFrom: 404,
					userId,
				}),
			).rejects.toThrow();
		});

		expect(frames).toEqual([]);
	});
});

describe("getReference", () => {
	it("gives the kind of the owner, the latest builder, and each contributor", async () => {
		const serviceId = await seedUser(db, {
			kind: "service",
			username: "service-owner",
		});
		const systemId = await seedUser(db, {
			kind: "system",
			username: "system-builder",
		});
		const reference = await createReference(db, {
			name: "Reference",
			description: "",
			organism: "virus",
			userId: serviceId,
		});
		const indexId = await seedIndex(db, {
			referenceId: reference.id,
			userId: systemId,
			version: 0,
		});
		await seedChange(db, {
			referenceId: reference.id,
			userId: systemId,
			otuId: await seedOtu(db, reference.id),
			indexId,
		});

		const result = await getReference(db, reference.id);

		const system = {
			id: systemId,
			username: "system-builder",
			kind: "system",
		};

		expect(result.user).toEqual({
			id: serviceId,
			username: "service-owner",
			kind: "service",
		});
		expect(result.latestBuild?.user).toEqual(system);
		expect(result.contributors).toEqual([{ ...system, count: 1 }]);
	});
});

describe("createReference uploads", () => {
	it.each([
		["unfinished", { ready: false }],
		["deleted", { deletedAt: new Date() }],
		["wrong-type", { type: "reads" }],
	] as const)("rejects an upload that is %s", async (_state, overrides) => {
		const uploadId = await seedUpload(overrides);

		await expect(
			createReference(db, {
				name: "Imported",
				description: "",
				organism: "",
				importFrom: uploadId,
				userId,
			}),
		).rejects.toThrow(ReferenceImportUploadNotFoundError);

		expect(await db.select().from(legacyReferences)).toHaveLength(0);
		expect(await db.select().from(tasks)).toHaveLength(0);
	});
});

describe("updateReference", () => {
	it("publishes an update frame", async () => {
		const referenceId = await seedReference();

		const frames = await collectFrames(client, async () => {
			await updateReference(db, referenceId, { name: "Renamed" });
		});

		expect(frames).toEqual([
			{ domain: "references", resource_id: referenceId, operation: "update" },
		]);
	});

	// Nothing was written, so every connected browser would refetch the
	// reference for a change that did not happen.
	it("publishes nothing when the patch is empty", async () => {
		const referenceId = await seedReference();

		const frames = await collectFrames(client, async () => {
			await updateReference(db, referenceId, {});
		});

		expect(frames).toEqual([]);
	});
});

describe("setReferenceArchived", () => {
	it("publishes an update frame", async () => {
		const referenceId = await seedReference();

		const frames = await collectFrames(client, async () => {
			await setReferenceArchived(db, referenceId, true);
		});

		expect(frames).toEqual([
			{ domain: "references", resource_id: referenceId, operation: "update" },
		]);
	});
});

describe("membership", () => {
	it("publishes an update frame for each user change", async () => {
		const referenceId = await seedReference();
		const memberId = await seedUser(db, { username: "bob" });

		const frames = await collectFrames(client, async () => {
			await addReferenceUser(db, referenceId, memberId, { modify: true });
			await updateReferenceUser(db, referenceId, memberId, { build: true });
			await removeReferenceUser(db, referenceId, memberId);
		});

		expect(frames).toEqual([
			{ domain: "references", resource_id: referenceId, operation: "update" },
			{ domain: "references", resource_id: referenceId, operation: "update" },
			{ domain: "references", resource_id: referenceId, operation: "update" },
		]);
	});

	it("publishes an update frame for each group change", async () => {
		const referenceId = await seedReference();
		const groupId = await seedGroup();

		const frames = await collectFrames(client, async () => {
			await addReferenceGroup(db, referenceId, groupId, { modify: true });
			await updateReferenceGroup(db, referenceId, groupId, { build: true });
			await removeReferenceGroup(db, referenceId, groupId);
		});

		expect(frames).toEqual([
			{ domain: "references", resource_id: referenceId, operation: "update" },
			{ domain: "references", resource_id: referenceId, operation: "update" },
			{ domain: "references", resource_id: referenceId, operation: "update" },
		]);
	});

	it.each(["system", "unknown"] as const)(
		"refuses to add a %s principal",
		async (kind) => {
			const referenceId = await seedReference();
			const principalId = await seedUser(db, { kind, username: kind });

			await expect(
				addReferenceUser(db, referenceId, principalId, {}),
			).rejects.toBeInstanceOf(ReferenceMemberConflictError);
		},
	);

	it("adds a service principal", async () => {
		const referenceId = await seedReference();
		const serviceId = await seedUser(db, {
			kind: "service",
			username: "uploader",
		});

		await expect(
			addReferenceUser(db, referenceId, serviceId, {}),
		).resolves.toMatchObject({ id: serviceId });
	});

	it("rejects a user who is already a member", async () => {
		const referenceId = await seedReference();
		const memberId = await seedUser(db, { username: "bob" });
		await addReferenceUser(db, referenceId, memberId, {});

		await expect(
			addReferenceUser(db, referenceId, memberId, {}),
		).rejects.toBeInstanceOf(ReferenceMemberConflictError);
	});

	it("rejects a user who has not set up their account", async () => {
		const referenceId = await seedReference();
		const memberId = await seedUser(db, { lifecycleState: "pending" });

		await expect(
			addReferenceUser(db, referenceId, memberId, {}),
		).rejects.toBeInstanceOf(ReferenceMemberConflictError);
	});

	it("reads a pending member without a username", async () => {
		const referenceId = await seedReference();
		const memberId = await seedUser(db, { lifecycleState: "pending" });
		await db.insert(legacyReferenceUsers).values({
			reference_id: referenceId,
			user_id: memberId,
			build: false,
			modify: false,
			modify_otu: false,
		});

		const reference = await getReference(db, referenceId);
		const updated = await updateReferenceUser(db, referenceId, memberId, {
			build: true,
		});

		expect(reference.users.find((user) => user.id === memberId)).toMatchObject({
			lifecycleState: "pending",
			username: null,
		});
		expect(updated).toMatchObject({
			id: memberId,
			lifecycleState: "pending",
			username: null,
			build: true,
		});
	});

	it("rejects a group that is already a member", async () => {
		const referenceId = await seedReference();
		const groupId = await seedGroup();
		await addReferenceGroup(db, referenceId, groupId, {});

		await expect(
			addReferenceGroup(db, referenceId, groupId, {}),
		).rejects.toBeInstanceOf(ReferenceMemberConflictError);
	});

	it("adds a user once when two requests race", async () => {
		const referenceId = await seedReference();
		const memberId = await seedUser(db, { username: "bob" });

		const results = await Promise.allSettled([
			addReferenceUser(db, referenceId, memberId, {}),
			addReferenceUser(db, referenceId, memberId, {}),
		]);

		expect(results.map((result) => result.status).sort()).toEqual([
			"fulfilled",
			"rejected",
		]);
		expect(
			results.find((result) => result.status === "rejected")?.reason,
		).toBeInstanceOf(ReferenceMemberConflictError);
	});

	it("adds a group once when two requests race", async () => {
		const referenceId = await seedReference();
		const groupId = await seedGroup();

		const results = await Promise.allSettled([
			addReferenceGroup(db, referenceId, groupId, {}),
			addReferenceGroup(db, referenceId, groupId, {}),
		]);

		expect(results.map((result) => result.status).sort()).toEqual([
			"fulfilled",
			"rejected",
		]);
		expect(
			results.find((result) => result.status === "rejected")?.reason,
		).toBeInstanceOf(ReferenceMemberConflictError);
	});

	it("publishes nothing when the member does not exist", async () => {
		const referenceId = await seedReference();

		const frames = await collectFrames(client, async () => {
			await expect(removeReferenceUser(db, referenceId, 404)).rejects.toThrow();
		});

		expect(frames).toEqual([]);
	});
});

describe("checkReferenceVisibility", () => {
	it("returns true for an administrator and an existing reference", async () => {
		const referenceId = await seedReference();

		expect(
			await checkReferenceVisibility(db, referenceId, {
				userId,
				groupIds: [],
				isAdmin: true,
			}),
		).toBe(true);
	});

	it("returns false for an administrator and a missing reference", async () => {
		expect(
			await checkReferenceVisibility(db, 999_999, {
				userId,
				groupIds: [],
				isAdmin: true,
			}),
		).toBe(false);
	});
});
