import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createFakeInstrument, createFakeRun } from "@tests/fake/runs";
import { createFakeUserNested } from "@tests/fake/user";
import { mockFindInstruments } from "@tests/server-fn/instruments";
import { mockFindRuns } from "@tests/server-fn/runs";
import { mockListUsers } from "@tests/server-fn/users";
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

	it("counts the runs that match the filters", async () => {
		mockFindInstruments([createFakeInstrument({ id: 3, name: "Hall" })]);
		mockFindRuns([createFakeRun(), createFakeRun()]);
		await renderRoute("/runs");

		expect(await screen.findByText("2 runs")).toBeInTheDocument();
		expect(screen.getByRole("heading", { name: "Runs" })).toBeInTheDocument();

		mockFindRuns([createFakeRun()], 2);
		await userEvent.click(screen.getByRole("button", { name: "Instruments" }));
		await userEvent.click(await screen.findByRole("option", { name: "Hall" }));

		expect(await screen.findByText("1 run")).toBeInTheDocument();
		expect(screen.queryByText("2 runs")).not.toBeInTheDocument();
	});

	it("clears the search and every filter when nothing matches", async () => {
		mockFindInstruments([createFakeInstrument({ id: 3, name: "Hall" })]);
		const findRuns = mockFindRuns([], 1);
		const { router } = await renderRoute(
			"/runs?instrument=3&page=2&term=zzz&users=5",
		);

		expect(await screen.findByText("No matching runs")).toBeInTheDocument();

		mockFindRuns([createFakeRun({ name: "Spring" })]);
		await userEvent.click(
			screen.getByRole("button", { name: "Clear filters" }),
		);

		expect(
			await screen.findByRole("link", { name: "Spring" }),
		).toBeInTheDocument();
		expect(router.state.location.search).toEqual({});
		expect(screen.getByRole("textbox", { name: "Search runs" })).toHaveValue(
			"",
		);
		expect(findRuns).toHaveBeenLastCalledWith({
			data: {
				instrumentIds: [],
				page: 1,
				perPage: 25,
				technicianIds: [],
				term: "",
			},
		});
	});

	it("returns to the last page when the requested page is empty", async () => {
		const findRuns = mockFindRuns([]);
		findRuns.mockImplementation(async ({ data: { page } }) => ({
			foundCount: 25,
			items: page === 1 ? [createFakeRun({ name: "Spring" })] : [],
			page,
			pageCount: 1,
			perPage: 25,
			totalCount: 26,
		}));
		const { router } = await renderRoute("/runs?page=2&users=5");

		expect(
			await screen.findByRole("link", { name: "Spring" }),
		).toBeInTheDocument();
		expect(router.state.location.searchStr).toBe("?users=5");
	});

	it("has nothing to clear when there are no runs", async () => {
		mockFindRuns([]);
		await renderRoute("/runs");

		expect(await screen.findByText("No runs")).toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: "Clear filters" }),
		).not.toBeInTheDocument();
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

	it("filters by instruments picked from the popover, and removes one", async () => {
		mockFindInstruments([
			createFakeInstrument({ id: 3, name: "Hall" }),
			createFakeInstrument({ id: 4, name: "Lab" }),
		]);
		const findRuns = mockFindRuns([createFakeRun()]);
		const { router } = await renderRoute("/runs?page=2");

		await userEvent.click(
			await screen.findByRole("button", { name: "Instruments" }),
		);
		await userEvent.click(await screen.findByRole("option", { name: "Hall" }));
		await waitFor(() =>
			expect(router.state.location.searchStr).toBe("?instrument=3"),
		);
		await userEvent.click(screen.getByRole("option", { name: "Lab" }));

		await waitFor(() =>
			expect(findRuns).toHaveBeenLastCalledWith({
				data: {
					instrumentIds: [3, 4],
					page: 1,
					perPage: 25,
					technicianIds: [],
					term: "",
				},
			}),
		);

		await userEvent.keyboard("{Escape}");
		await userEvent.click(
			await screen.findByRole("button", {
				name: "Remove Hall instrument filter",
			}),
		);

		await waitFor(() =>
			expect(router.state.location.searchStr).toBe("?instrument=4"),
		);
		expect(
			screen.queryByRole("button", { name: "Remove Hall instrument filter" }),
		).not.toBeInTheDocument();
	});

	it("filters by the users picked as technicians, and removes one", async () => {
		const bob = createFakeUserNested({ username: "bob" });
		const eve = createFakeUserNested({ username: "eve" });
		mockFindInstruments([]);
		mockListUsers([bob, eve]);
		const findRuns = mockFindRuns([createFakeRun()]);
		const { router } = await renderRoute("/runs?page=2");

		await userEvent.click(await screen.findByRole("button", { name: "Users" }));
		await userEvent.click(await screen.findByRole("option", { name: "bob" }));
		await waitFor(() =>
			expect(router.state.location.searchStr).toBe(`?users=${bob.id}`),
		);
		await userEvent.click(screen.getByRole("option", { name: "eve" }));

		await waitFor(() =>
			expect(findRuns).toHaveBeenLastCalledWith({
				data: {
					instrumentIds: [],
					page: 1,
					perPage: 25,
					technicianIds: [bob.id, eve.id],
					term: "",
				},
			}),
		);

		await userEvent.keyboard("{Escape}");
		await userEvent.click(
			await screen.findByRole("button", { name: "Remove bob user filter" }),
		);

		await waitFor(() =>
			expect(router.state.location.searchStr).toBe(`?users=${eve.id}`),
		);
	});

	it("reads a link with one instrument and keeps it through a search", async () => {
		mockFindInstruments([createFakeInstrument({ id: 3, name: "Hall" })]);
		const findRuns = mockFindRuns([createFakeRun()]);
		const { router } = await renderRoute("/runs?instrument=3");

		expect(
			await screen.findByRole("button", {
				name: "Remove Hall instrument filter",
			}),
		).toBeInTheDocument();

		await userEvent.type(
			screen.getByRole("textbox", { name: "Search runs" }),
			"A",
		);
		await waitFor(() =>
			expect(findRuns).toHaveBeenLastCalledWith({
				data: {
					instrumentIds: [3],
					page: 1,
					perPage: 25,
					technicianIds: [],
					term: "A",
				},
			}),
		);

		await userEvent.click(
			await screen.findByRole("button", { name: "Clear search term" }),
		);

		await waitFor(() =>
			expect(router.state.location.searchStr).toBe("?instrument=3"),
		);
		expect(screen.getByRole("textbox", { name: "Search runs" })).toHaveValue(
			"",
		);
	});

	it("keeps an instrument that does not exist removable", async () => {
		mockFindInstruments([]);
		mockFindRuns([]);
		const { router } = await renderRoute("/runs?instrument=404");

		expect(
			await screen.findByText("No runs match the current search and filters."),
		).toBeInTheDocument();

		await userEvent.click(
			await screen.findByRole("button", {
				name: "Remove Instrument 404 instrument filter",
			}),
		);

		await waitFor(() => expect(router.state.location.search).toEqual({}));
	});
});
