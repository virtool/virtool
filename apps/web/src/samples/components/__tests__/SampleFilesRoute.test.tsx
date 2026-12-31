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

		expect(await screen.findByRole("link", { name: "Spring" })).toHaveAttribute(
			"href",
			"/runs/5",
		);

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
			screen.getByRole("button", { name: "Show all files" }),
		);

		await waitFor(() =>
			expect(findUploads).toHaveBeenLastCalledWith({
				data: expect.objectContaining({ runId: undefined, sort: "size" }),
			}),
		);
		expect(await screen.findByText("1 file")).toBeInTheDocument();
		expect(screen.queryByText("1 selected")).not.toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: "Show all files" }),
		).not.toBeInTheDocument();
	});

	it("says that a run has no unused files", async () => {
		mockFindUploads([]);

		await renderRoute("/samples/files?run=5", { account });

		expect(
			await screen.findByText("There are no unused files from this run."),
		).toBeInTheDocument();
	});

	it("says when the run does not exist, and still offers every file", async () => {
		mockFindUploads([]);
		runServerFnMocks.getRunFn.mockRejectedValue(
			Object.assign(new Error("Run not found."), { status: 404 }),
		);

		await renderRoute("/samples/files?run=404", { account });

		expect(
			await screen.findByText("This run doesn't exist."),
		).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "Show all files" }),
		).toBeInTheDocument();
	});
});
