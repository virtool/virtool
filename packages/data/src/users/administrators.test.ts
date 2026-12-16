import type { UserKind } from "@virtool/contracts";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { seedUser } from "../auth/test/fixtures";
import type { Db } from "../db/pg";
import { users } from "../db/schema/users";
import { createTestDatabase, type TestDatabase } from "../db/test/fixtures";
import {
	assertFullAdministratorRemains,
	LastFullAdministratorError,
} from "./administrators";

let database: TestDatabase;
let db: Db;

beforeAll(async () => {
	database = await createTestDatabase();
	db = database.db;
}, 60_000);

afterAll(async () => {
	await database.drop();
});

beforeEach(async () => {
	await db.delete(users);
});

describe("assertFullAdministratorRemains", () => {
	it("refuses the last full administrator", async () => {
		const userId = await seedUser(db, { administratorRole: "full" });

		await expect(
			assertFullAdministratorRemains(db, userId),
		).rejects.toBeInstanceOf(LastFullAdministratorError);
	});

	it("allows the change when another full administrator remains", async () => {
		const userId = await seedUser(db, { administratorRole: "full" });
		await seedUser(db, { administratorRole: "full", username: "bob" });

		await expect(
			assertFullAdministratorRemains(db, userId),
		).resolves.toBeUndefined();
	});

	it("allows the change when the user is not a counted full administrator", async () => {
		await seedUser(db, { administratorRole: "full" });
		const userId = await seedUser(db, {
			administratorRole: "users",
			username: "bob",
		});

		await expect(
			assertFullAdministratorRemains(db, userId),
		).resolves.toBeUndefined();
	});

	it.each<UserKind>(["service", "system", "unknown"])(
		"does not count a %s principal with the full role",
		async (kind) => {
			const userId = await seedUser(db, { administratorRole: "full" });
			await seedUser(db, {
				administratorRole: "full",
				kind,
				username: "robot",
			});

			await expect(
				assertFullAdministratorRemains(db, userId),
			).rejects.toBeInstanceOf(LastFullAdministratorError);
		},
	);

	it("does not count a deactivated full administrator", async () => {
		const userId = await seedUser(db, { administratorRole: "full" });
		await seedUser(db, {
			active: false,
			administratorRole: "full",
			username: "bob",
		});

		await expect(
			assertFullAdministratorRemains(db, userId),
		).rejects.toBeInstanceOf(LastFullAdministratorError);
	});

	it("does not count a full administrator who has not completed setup", async () => {
		const userId = await seedUser(db, { administratorRole: "full" });
		await seedUser(db, {
			administratorRole: "full",
			lifecycleState: "pending",
		});

		await expect(
			assertFullAdministratorRemains(db, userId),
		).rejects.toBeInstanceOf(LastFullAdministratorError);
	});

	it("lets only one of two concurrent removals succeed", async () => {
		const alice = await seedUser(db, { administratorRole: "full" });
		const bob = await seedUser(db, {
			administratorRole: "full",
			username: "bob",
		});

		function demote(userId: number) {
			return db.transaction(async (tx) => {
				await assertFullAdministratorRemains(tx, userId);
				await tx
					.update(users)
					.set({ administratorRole: null })
					.where(eq(users.id, userId));
			});
		}

		const results = await Promise.allSettled([demote(alice), demote(bob)]);

		expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
		const rejected = results.filter((r) => r.status === "rejected");
		expect(rejected).toHaveLength(1);
		expect(rejected[0]?.reason).toBeInstanceOf(LastFullAdministratorError);

		const remaining = await db
			.select({ id: users.id })
			.from(users)
			.where(eq(users.administratorRole, "full"));
		expect(remaining).toHaveLength(1);
	});
});
