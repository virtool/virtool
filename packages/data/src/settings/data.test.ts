import {
	MAX_UPLOAD_SIZE,
	UPLOAD_SWEEP_AGE_DAYS_CEILING,
	UPLOAD_SWEEP_AGE_DAYS_FLOOR,
} from "@virtool/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { Db } from "../db/pg";
import { settings } from "../db/schema/settings";
import { createTestDatabase, type TestDatabase } from "../db/test/fixtures";
import { DEFAULT_SETTINGS, getSettings, updateSettings } from "./data";
import { seedSettings } from "./test/fixtures";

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
	await db.delete(settings);
});

function countRows(): Promise<{ id: number }[]> {
	return db.select({ id: settings.id }).from(settings);
}

describe("getSettings", () => {
	it("returns the stored settings", async () => {
		await seedSettings(db, {
			defaultSourceTypes: ["genotype", "serotype"],
			enableSentry: false,
			minimumPasswordLength: 12,
			sampleGroup: "force_choice",
		});

		await expect(getSettings(db)).resolves.toEqual({
			...DEFAULT_SETTINGS,
			defaultSourceTypes: ["genotype", "serotype"],
			enableSentry: false,
			minimumPasswordLength: 12,
			sampleGroup: "force_choice",
		});
	});

	it("seeds the defaults when the row is absent", async () => {
		await expect(getSettings(db)).resolves.toEqual(DEFAULT_SETTINGS);
	});

	it("persists the defaults it seeds", async () => {
		await getSettings(db);

		const [row] = await db.select().from(settings);

		expect(row).toMatchObject({ id: 1, ...DEFAULT_SETTINGS });
	});

	it("leaves a single row when called repeatedly", async () => {
		await getSettings(db);
		await getSettings(db);

		await expect(countRows()).resolves.toHaveLength(1);
	});

	it("does not duplicate the row when called concurrently", async () => {
		const [first, second] = await Promise.all([
			getSettings(db),
			getSettings(db),
		]);

		expect(first).toEqual(DEFAULT_SETTINGS);
		expect(second).toEqual(DEFAULT_SETTINGS);
		await expect(countRows()).resolves.toHaveLength(1);
	});

	it("does not overwrite settings that are already stored", async () => {
		await seedSettings(db, { minimumPasswordLength: 20 });

		await getSettings(db);

		await expect(getSettings(db)).resolves.toMatchObject({
			minimumPasswordLength: 20,
		});
	});
});

describe("updateSettings", () => {
	it("applies the given values and returns the full settings", async () => {
		await seedSettings(db, { enableSentry: true, minimumPasswordLength: 8 });

		await expect(
			updateSettings(db, { enableSentry: false, minimumPasswordLength: 12 }),
		).resolves.toEqual({
			...DEFAULT_SETTINGS,
			enableSentry: false,
			minimumPasswordLength: 12,
		});

		await expect(getSettings(db)).resolves.toMatchObject({
			enableSentry: false,
			minimumPasswordLength: 12,
		});
	});

	it("leaves unspecified values untouched", async () => {
		await seedSettings(db, {
			defaultSourceTypes: ["genotype"],
			sampleGroup: "force_choice",
		});

		await updateSettings(db, { enableSentry: false });

		await expect(getSettings(db)).resolves.toMatchObject({
			defaultSourceTypes: ["genotype"],
			sampleGroup: "force_choice",
			enableSentry: false,
		});
	});

	it("seeds the defaults when the row is absent", async () => {
		await expect(updateSettings(db, { enableSentry: false })).resolves.toEqual({
			...DEFAULT_SETTINGS,
			enableSentry: false,
		});

		await expect(countRows()).resolves.toHaveLength(1);
	});

	it("stores a new cache storage budget", async () => {
		await seedSettings(db);

		await expect(
			updateSettings(db, { cacheStorageBudget: 50 * 1000 ** 3 }),
		).resolves.toMatchObject({ cacheStorageBudget: 50 * 1000 ** 3 });

		await expect(getSettings(db)).resolves.toMatchObject({
			cacheStorageBudget: 50 * 1000 ** 3,
		});
	});

	it("stores a new maximum upload size", async () => {
		await seedSettings(db);

		await expect(
			updateSettings(db, { maxUploadSize: 20_000_000_000 }),
		).resolves.toMatchObject({ maxUploadSize: 20_000_000_000 });

		await expect(getSettings(db)).resolves.toMatchObject({
			maxUploadSize: 20_000_000_000,
		});
	});

	it("accepts the application ceiling as the maximum upload size", async () => {
		await expect(
			updateSettings(db, { maxUploadSize: MAX_UPLOAD_SIZE }),
		).resolves.toMatchObject({ maxUploadSize: MAX_UPLOAD_SIZE });
	});

	it.each([0, -1, MAX_UPLOAD_SIZE + 1])(
		"rejects an invalid maximum upload size of %s",
		async (maxUploadSize) => {
			await seedSettings(db);
			await expect(updateSettings(db, { maxUploadSize })).rejects.toMatchObject(
				{
					cause: { constraint_name: "ck_settings_max_upload_size" },
				},
			);
			await expect(getSettings(db)).resolves.toMatchObject({
				maxUploadSize: DEFAULT_SETTINGS.maxUploadSize,
			});
		},
	);

	it.each([UPLOAD_SWEEP_AGE_DAYS_FLOOR, UPLOAD_SWEEP_AGE_DAYS_CEILING])(
		"accepts an upload sweep age of %s days",
		async (uploadSweepAgeDays) => {
			await expect(
				updateSettings(db, { uploadSweepAgeDays }),
			).resolves.toMatchObject({ uploadSweepAgeDays });
		},
	);

	it.each([UPLOAD_SWEEP_AGE_DAYS_FLOOR - 1, UPLOAD_SWEEP_AGE_DAYS_CEILING + 1])(
		"rejects an upload sweep age of %s days",
		async (uploadSweepAgeDays) => {
			await expect(
				updateSettings(db, { uploadSweepAgeDays }),
			).rejects.toMatchObject({
				cause: { constraint_name: "ck_settings_upload_sweep_age_days" },
			});
		},
	);

	it("returns the stored settings when given no values", async () => {
		await seedSettings(db, { minimumPasswordLength: 15 });

		await expect(updateSettings(db, {})).resolves.toMatchObject({
			minimumPasswordLength: 15,
		});
	});
});

describe("DEFAULT_SETTINGS", () => {
	// These must match the values the migration seeds the row with. A drift
	// means a fresh deployment gets different settings depending on whether the
	// migration or this seeded the row.
	it("declares the values the settings row is seeded with", () => {
		expect(DEFAULT_SETTINGS).toEqual({
			cacheStorageBudget: 100 * 1000 ** 3,
			defaultSourceTypes: ["isolate", "strain"],
			emailApiKey: null,
			emailEnabled: false,
			emailReplyToAddress: "",
			emailSenderAddress: "",
			emailSenderName: "",
			enableSentry: true,
			maxUploadSize: 5_000_000_000,
			minimumPasswordLength: 15,
			mfaPolicy: "optional",
			ncbiApiKey: null,
			sampleAllRead: true,
			sampleAllWrite: false,
			sampleGroup: "none",
			sampleGroupRead: true,
			sampleGroupWrite: false,
			uploadSweepAgeDays: 30,
			uploadSweepEnabled: true,
		});
	});
});
