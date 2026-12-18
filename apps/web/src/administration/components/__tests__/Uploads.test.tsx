import { screen } from "@testing-library/react";
import { createFakeSettings } from "@tests/fake/administrator";
import {
	mockGetUploadUsage,
	mockSettingsStore,
} from "@tests/server-fn/settings";
import { renderWithProviders } from "@tests/setup";
import { describe, expect, it } from "vitest";

const { default: Uploads } = await import("../Uploads");

describe("<Uploads>", () => {
	it("shows the count and size charts before the settings", async () => {
		mockSettingsStore(createFakeSettings());
		mockGetUploadUsage([
			{
				keptCount: 1204,
				keptSize: 25_000_000_000,
				pendingCount: 37,
				pendingSize: 1_500_000_000,
				recordedAt: new Date("2026-09-11T12:00:00Z"),
			},
		]);

		renderWithProviders(<Uploads />);

		const countHeading = await screen.findByRole("heading", {
			name: "Uploads over 30 days",
		});
		const sizeHeading = screen.getByRole("heading", {
			name: "Upload size over 30 days",
		});
		const cleanupHeading = screen.getByRole("heading", {
			name: "Upload Cleanup",
		});

		expect(screen.getByText("1,204 kept · 37 pending deletion")).toBeVisible();
		expect(
			screen.getByText("25.0 GB kept · 1.5 GB pending deletion"),
		).toBeVisible();
		expect(
			countHeading.compareDocumentPosition(sizeHeading) &
				Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
		expect(
			sizeHeading.compareDocumentPosition(cleanupHeading) &
				Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
	});
});
