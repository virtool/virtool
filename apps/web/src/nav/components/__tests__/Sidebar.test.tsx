import { screen } from "@testing-library/react";
import { renderWithRouter } from "@tests/setup";
import { describe, expect, it } from "vitest";
import Sidebar from "../Sidebar";

describe("<Sidebar />", () => {
	it.each(["/samples", "/runs"])(
		"should show the same links in order at %s",
		async (path) => {
			await renderWithRouter(<Sidebar administratorRole="full" />, path);

			expect(
				screen
					.getAllByRole("link")
					.map((link) => [link.textContent, link.getAttribute("href")]),
			).toEqual([
				["Browse", "/samples"],
				["Files", "/samples/files"],
				["Runs", "/runs"],
				["Instruments", "/runs/instruments"],
				["Labels", "/samples/labels"],
				["Settings", "/samples/settings"],
			]);
		},
	);

	it.each(["/samples", "/runs"])(
		"should hide Settings from users who are not full administrators at %s",
		async (path) => {
			await renderWithRouter(<Sidebar administratorRole="settings" />, path);

			expect(screen.getByRole("link", { name: "Runs" })).toBeInTheDocument();
			expect(
				screen.queryByRole("link", { name: "Settings" }),
			).not.toBeInTheDocument();
		},
	);

	it.each([
		["/samples", "Browse"],
		["/samples/5/general", "Browse"],
		["/runs", "Runs"],
		["/runs/3", "Runs"],
		["/samples/files", "Files"],
		["/runs/instruments", "Instruments"],
		["/samples/labels", "Labels"],
		["/samples/settings", "Settings"],
	])("should mark only one link as current at %s", async (path, title) => {
		await renderWithRouter(<Sidebar administratorRole="full" />, path);

		const current = screen.getAllByRole("link", { current: "page" });

		expect(current.map((link) => link.textContent)).toEqual([title]);
		expect(current[0]).toHaveClass("text-gray-900");

		for (const link of screen.getAllByRole("link")) {
			if (link !== current[0]) {
				expect(link).toHaveClass("text-gray-500");
			}
		}
	});
});
