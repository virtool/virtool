import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { seedUser } from "../auth/test/fixtures";
import type { Db } from "../db/pg";
import { users } from "../db/schema/users";
import { createTestDatabase, type TestDatabase } from "../db/test/fixtures";
import { getSeededPrincipalIds } from "./principals";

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

describe("getSeededPrincipalIds", () => {
	it("returns the ids of the unknown and virtool principals", async () => {
		await seedUser(db, { username: "ada" });
		const unknown = await seedUser(db, {
			username: "unknown",
			kind: "unknown",
		});
		const virtool = await seedUser(db, { username: "virtool", kind: "system" });

		expect(await getSeededPrincipalIds(db)).toEqual({ unknown, virtool });
	});

	it("ignores a human that holds a seeded username", async () => {
		await seedUser(db, { username: "unknown" });
		await seedUser(db, { username: "virtool", kind: "system" });

		await expect(getSeededPrincipalIds(db)).rejects.toThrow(
			"the seeded principals are missing",
		);
	});
});

describe("constraints by kind", () => {
	async function insertPrincipal(values: Partial<typeof users.$inferInsert>) {
		await db.insert(users).values({
			kind: "system",
			username: "robot",
			settings: {},
			...values,
		});
	}

	it("accepts a non-human principal with no credential", async () => {
		await insertPrincipal({});

		expect(await db.select({ kind: users.kind }).from(users)).toEqual([
			{ kind: "system" },
		]);
	});

	it("rejects a non-human principal that has a password", async () => {
		await expect(
			insertPrincipal({ password: Buffer.from("hash") }),
		).rejects.toMatchObject({
			cause: { constraint_name: "non_human_has_no_password" },
		});
	});

	it("rejects a non-human principal that has two-factor", async () => {
		await expect(
			insertPrincipal({ twoFactorEnabled: true }),
		).rejects.toMatchObject({
			cause: { constraint_name: "non_human_has_no_two_factor" },
		});
	});

	it("rejects a pending non-human principal", async () => {
		await expect(
			insertPrincipal({ lifecycleState: "pending", username: null }),
		).rejects.toMatchObject({
			cause: { constraint_name: "non_human_is_normal" },
		});
	});

	it("rejects a human without a password change date", async () => {
		await expect(insertPrincipal({ kind: "human" })).rejects.toMatchObject({
			cause: { constraint_name: "human_has_last_password_change" },
		});
	});
});
