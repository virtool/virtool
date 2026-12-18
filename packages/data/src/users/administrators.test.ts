import type { UserKind } from "@virtool/contracts";
import { eq } from "drizzle-orm";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	onTestFinished,
	vi,
} from "vitest";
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

	it("does not count a full administrator whose access is revoked", async () => {
		const userId = await seedUser(db, { administratorRole: "full" });
		const revoked = await seedUser(db, {
			administratorRole: "full",
			username: "bob",
		});
		await db
			.update(users)
			.set({ accessRevokedAt: new Date() })
			.where(eq(users.id, revoked));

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

		const other = database.connect();
		const observer = database.connect();
		onTestFinished(() => other.close());
		onTestFinished(() => observer.close());

		function demote(
			target: Db,
			userId: number,
			beforeUpdate?: () => Promise<void>,
		) {
			return target.transaction(async (tx) => {
				await assertFullAdministratorRemains(tx, userId);
				await beforeUpdate?.();
				await tx
					.update(users)
					.set({ administratorRole: null })
					.where(eq(users.id, userId));
			});
		}

		// Alice's removal holds its locks until Bob's removal is waiting on them,
		// so the two genuinely contend.
		//
		// Bob's removal can reject before Alice's settles, so its rejection is
		// handled from the start.
		let bobRefusal: Promise<void> | undefined;
		const aliceRemoval = demote(db, alice, async () => {
			bobRefusal = expect(demote(other.db, bob)).rejects.toBeInstanceOf(
				LastFullAdministratorError,
			);
			await vi.waitFor(async () => {
				const [row] = await observer.client`
					select count(*)::int as waiting
					from pg_stat_activity
					where datname = current_database() and wait_event_type = 'Lock'
				`;
				expect(row?.waiting).toBe(1);
			});
		});

		await aliceRemoval;
		await bobRefusal;

		const remaining = await db
			.select({ id: users.id })
			.from(users)
			.where(eq(users.administratorRole, "full"));
		expect(remaining).toEqual([{ id: bob }]);
	});
});
