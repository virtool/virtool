import { screen } from "@testing-library/react";
import { createFakeSettings } from "@tests/fake/administrator";
import {
	mockGetUploadUsage,
	mockSettingsStore,
} from "@tests/server-fn/settings";
import { renderWithProviders } from "@tests/setup";
import { takeShot } from "@tests/shot";
import type { UploadUsageSnapshot } from "@virtool/contracts";
import { it } from "vitest";
import Uploads from "../Uploads";

const HOUR = 60 * 60 * 1000;
const HOURS = 30 * 24;
const GIGABYTE = 1_000_000_000;

/**
 * Thirty days of hourly snapshots. Cleanup is off until `enabledAtHour`, so
 * the pending values grow, and then drop on the first run after it.
 */
function createUsage(enabledAtHour: number): UploadUsageSnapshot[] {
	const start = Date.UTC(2026, 10, 18);

	return Array.from({ length: HOURS }, (_, hour) => {
		const kept = 1100 + Math.round(hour * 0.35 + 25 * Math.sin(hour / 17));
		const pending =
			hour < enabledAtHour
				? 420 + Math.round(hour * 0.9)
				: Math.round(4 + 3 * Math.sin(hour / 5));

		return {
			keptCount: kept,
			keptSize: kept * 0.021 * GIGABYTE,
			pendingCount: pending,
			pendingSize: pending * 0.018 * GIGABYTE,
			recordedAt: new Date(start + hour * HOUR),
		};
	});
}

it("uploads with cleanup turned on after 22 days", async () => {
	mockSettingsStore(createFakeSettings());
	mockGetUploadUsage(createUsage(22 * 24));

	renderWithProviders(<Uploads />);
	await screen.findByRole("img", { name: /Upload count/ });

	await takeShot();
});

it("uploads with no usage history", async () => {
	mockSettingsStore(createFakeSettings());
	mockGetUploadUsage([]);

	renderWithProviders(<Uploads />);
	await screen.findByText("Upload Cleanup");

	await takeShot();
});
