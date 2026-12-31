import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createFakeInstrument, createFakeRun } from "@tests/fake/runs";
import { createFakeUserNested } from "@tests/fake/user";
import { mockFindInstruments } from "@tests/server-fn/instruments";
import { mockFindRuns } from "@tests/server-fn/runs";
import { renderRoute } from "@tests/setup";
import { describe, expect, it } from "vitest";

describe("<RunList />", () => {
	it("lists runs and links to them", async () => {
		const run = createFakeRun({
			flowcell: "000000000-A1B2C",
			name: "Spring",
			technician: createFakeUserNested({ kind: "human", username: "bob" }),
		});
		mockFindRuns([run]);

		await renderRoute("/runs");

		expect(await screen.findByRole("link", { name: "Spring" })).toHaveAttribute(
			"href",
			`/runs/${run.id}`,
		);
		expect(screen.getByText("000000000-A1B2C")).toBeInTheDocument();
		expect(screen.getByText("bob")).toBeInTheDocument();
		expect(screen.getByRole("link", { name: "Instruments" })).toHaveAttribute(
			"href",
			"/runs/instruments",
		);
	});

	it("says when a run has no technician", async () => {
		mockFindRuns([createFakeRun({ technician: null })]);

		await renderRoute("/runs");

		expect(
			await screen.findByRole("cell", { name: "None" }),
		).toBeInTheDocument();
	});

	it("puts the search term in the url", async () => {
		mockFindRuns([]);
		const { router } = await renderRoute("/runs");

		await userEvent.type(
			await screen.findByRole("textbox", { name: "Search runs" }),
			"A1B",
		);

		await waitFor(() =>
			expect(router.state.location.search).toMatchObject({ term: "A1B" }),
		);
		expect(await screen.findByText("No matching runs")).toBeInTheDocument();
	});

	it("keeps the instrument filter through a search, until it is cleared", async () => {
		mockFindInstruments([createFakeInstrument({ id: 3, name: "Hall" })]);
		const findRuns = mockFindRuns([createFakeRun()]);
		const { router } = await renderRoute("/runs?instrument=3");

		expect(
			await screen.findByText("Showing only runs from Hall"),
		).toBeInTheDocument();

		await userEvent.type(
			screen.getByRole("textbox", { name: "Search runs" }),
			"A",
		);
		await waitFor(() =>
			expect(findRuns).toHaveBeenLastCalledWith({
				data: { instrumentId: 3, page: 1, perPage: 25, term: "A" },
			}),
		);

		await userEvent.click(
			await screen.findByRole("button", { name: "Show all runs" }),
		);

		await waitFor(() =>
			expect(router.state.location.search).toEqual({ term: "A" }),
		);
		expect(
			screen.queryByRole("button", { name: "Show all runs" }),
		).not.toBeInTheDocument();
	});

	it("says when the instrument does not exist", async () => {
		mockFindInstruments([]);
		mockFindRuns([]);

		await renderRoute("/runs?instrument=404");

		expect(
			await screen.findByText("This instrument doesn't exist."),
		).toBeInTheDocument();
		expect(
			screen.getByText("There are no runs from this instrument."),
		).toBeInTheDocument();
	});
});
