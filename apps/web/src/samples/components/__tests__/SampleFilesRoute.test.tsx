import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createFakeAccount } from "@tests/fake/account";
import { createFakeFile } from "@tests/fake/files";
import { createFakePermissions } from "@tests/fake/permissions";
import { createFakeRun } from "@tests/fake/runs";
import { mockFindInstruments } from "@tests/server-fn/instruments";
import { mockFindLabels } from "@tests/server-fn/labels";
import { mockGetRun, runServerFnMocks } from "@tests/server-fn/runs";
import { mockFindUploads } from "@tests/server-fn/uploads";
import { renderRoute } from "@tests/setup";
import { beforeEach, describe, expect, it } from "vitest";

const account = createFakeAccount({
	permissions: createFakePermissions({ create_sample: true }),
});

describe("the run filter on the sample Files page", () => {
	const run = createFakeRun({ id: 5, name: "Spring" });

	beforeEach(() => {
		mockFindInstruments([]);
		mockFindLabels([]);
		mockGetRun(run);
	});

	it("keeps the filter through sorting, and clears it with the selection", async () => {
		const findUploads = mockFindUploads([
			createFakeFile({ name: "leaf.fastq.gz" }),
		]);

		await renderRoute("/samples/files?run=5&page=1", { account });

		const chip = await screen.findByRole("button", {
			name: "Remove Spring run filter",
		});

		await userEvent.click(screen.getByRole("button", { name: /^Size/ }));
		await waitFor(() =>
			expect(findUploads).toHaveBeenLastCalledWith({
				data: expect.objectContaining({ runId: 5, sort: "size" }),
			}),
		);

		await userEvent.click(
			await screen.findByRole("checkbox", { name: "Select leaf.fastq.gz" }),
		);
		expect(screen.getByText("1 selected")).toBeInTheDocument();

		await userEvent.click(
			screen.getByRole("button", { name: "Remove Spring run filter" }),
		);

		await waitFor(() =>
			expect(findUploads).toHaveBeenLastCalledWith({
				data: expect.objectContaining({ runId: undefined, sort: "size" }),
			}),
		);
		expect(await screen.findByText("1 file")).toBeInTheDocument();
		expect(screen.queryByText("1 selected")).not.toBeInTheDocument();
		expect(chip).not.toBeInTheDocument();
		expect(
			screen.queryByRole("group", { name: "Filters" }),
		).not.toBeInTheDocument();
	});

	it("says that a run has no unused files", async () => {
		mockFindUploads([]);

		await renderRoute("/samples/files?run=5", { account });

		expect(
			await screen.findByText("There are no unused files from this run."),
		).toBeInTheDocument();
	});

	it("keeps a run that does not exist removable", async () => {
		mockFindUploads([]);
		runServerFnMocks.getRunFn.mockRejectedValue(
			Object.assign(new Error("Run not found."), { status: 404 }),
		);

		const { router } = await renderRoute("/samples/files?run=404", { account });

		await userEvent.click(
			await screen.findByRole("button", {
				name: "Remove Run 404 run filter",
			}),
		);

		await waitFor(() => expect(router.state.location.search).toEqual({}));
	});

	it("names the run once, links to it, and shows no grouping switch", async () => {
		const findUploads = mockFindUploads([
			createFakeFile({
				name: "leaf.fastq.gz",
				run: { id: 5, name: "Spring" },
			}),
		]);

		await renderRoute("/samples/files?run=5&groupByRun=true", { account });

		expect(
			await screen.findByRole("link", { name: "View run" }),
		).toHaveAttribute("href", "/runs/5");
		expect(await screen.findAllByText("Spring")).toHaveLength(1);
		expect(
			screen.queryByRole("switch", { name: "Group by run" }),
		).not.toBeInTheDocument();
		expect(findUploads).toHaveBeenLastCalledWith({
			data: expect.objectContaining({ groupByRun: false, runId: 5 }),
		});
	});
});

describe("the grouping switch on the sample Files page", () => {
	beforeEach(() => {
		mockFindInstruments([]);
		mockFindLabels([]);
	});

	it("keeps its state in the URL and returns to the first page", async () => {
		const findUploads = mockFindUploads([createFakeFile()]);
		findUploads.mockImplementation(async ({ data }) => ({
			items: [createFakeFile()],
			foundCount: 60,
			totalCount: 60,
			page: data.page,
			pageCount: 3,
			perPage: 25,
			runGroups: null,
		}));

		const { router } = await renderRoute("/samples/files?page=2&sort=size", {
			account,
		});

		function getSearchParams() {
			return Object.fromEntries(
				new URLSearchParams(router.state.location.searchStr),
			);
		}

		const toggle = await screen.findByRole("switch", { name: "Group by run" });
		expect(toggle).not.toBeChecked();

		await userEvent.click(toggle);
		await waitFor(() =>
			expect(getSearchParams()).toEqual({
				groupByRun: "true",
				sort: "size",
			}),
		);
		await waitFor(() =>
			expect(findUploads).toHaveBeenLastCalledWith({
				data: expect.objectContaining({
					groupByRun: true,
					page: 1,
					sort: "size",
				}),
			}),
		);

		await userEvent.click(screen.getByRole("button", { name: /^Size/ }));
		await waitFor(() =>
			expect(getSearchParams()).toEqual({
				direction: "ascending",
				groupByRun: "true",
				sort: "size",
			}),
		);

		await userEvent.click(screen.getByRole("switch", { name: "Group by run" }));
		await waitFor(() =>
			expect(getSearchParams()).toEqual({
				direction: "ascending",
				sort: "size",
			}),
		);
	});

	it("can be turned off when the list is empty", async () => {
		mockFindUploads([], []);

		const { router } = await renderRoute("/samples/files?groupByRun=true", {
			account,
		});

		await userEvent.click(
			await screen.findByRole("switch", { name: "Group by run" }),
		);

		await waitFor(() => expect(router.state.location.search).toEqual({}));
	});

	it("keeps focus and the selection when the list is regrouped", async () => {
		const file = createFakeFile({ name: "leaf.fastq.gz" });
		const findUploads = mockFindUploads([file]);
		findUploads.mockImplementation(async ({ data }) => ({
			items: [file],
			foundCount: 1,
			totalCount: 1,
			page: 1,
			pageCount: 1,
			perPage: 25,
			runGroups: data.groupByRun
				? [{ fileCount: 1, instrument: null, run: null }]
				: null,
		}));

		await renderRoute("/samples/files", { account });

		await userEvent.click(
			await screen.findByRole("checkbox", { name: "Select leaf.fastq.gz" }),
		);
		await userEvent.click(screen.getByRole("switch", { name: "Group by run" }));

		expect(
			await screen.findByRole("heading", { name: "No run detected" }),
		).toBeInTheDocument();
		expect(screen.getByRole("switch", { name: "Group by run" })).toHaveFocus();
		expect(screen.getByText("1 selected")).toBeInTheDocument();
	});
});
