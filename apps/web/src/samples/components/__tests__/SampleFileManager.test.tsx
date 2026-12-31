import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createFakeAccount } from "@tests/fake/account";
import { createFakeFile } from "@tests/fake/files";
import { createFakeGroupMinimal } from "@tests/fake/groups";
import { createFakePermissions } from "@tests/fake/permissions";
import { createFakeInstrument, createFakeRun } from "@tests/fake/runs";
import { mockFindInstruments } from "@tests/server-fn/instruments";
import { mockGetRun } from "@tests/server-fn/runs";
import { mockFindUploads } from "@tests/server-fn/uploads";
import { mockGetAccount } from "@tests/server-fn/users";
import { renderWithRouter } from "@tests/setup";
import type { Upload, UploadRunGroup } from "@virtool/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import SampleFileManager from "../SampleFileManager";

const header = {
	flowcell: "000000000-A1B2C",
	instrument: "M1",
	lane: 1,
	readSide: null,
	runNumber: 7,
};

const run = { id: 7, name: "Autumn" };

const runGroup = {
	fileCount: 2,
	instrument: { id: 1, name: "Hall MiSeq", serial: "M1" },
	run,
};

const noRunGroup = { fileCount: 1, instrument: null, run: null };

async function renderFiles(
	files: Upload[],
	{
		runGroups = null,
		runId,
	}: { runGroups?: UploadRunGroup[] | null; runId?: number } = {},
) {
	mockFindUploads(files, runGroups);

	await renderWithRouter(
		<SampleFileManager
			direction="descending"
			groupByRun={runGroups !== null}
			labels={[]}
			onClearRun={vi.fn()}
			page={1}
			runId={runId}
			setGroupByRun={vi.fn()}
			setPage={vi.fn()}
			setSort={vi.fn()}
		/>,
	);
}

function getRow(name: string) {
	return screen.getByRole("row", { name: new RegExp(name) });
}

async function select(...names: string[]) {
	for (const name of names) {
		await userEvent.click(
			await screen.findByRole("checkbox", { name: `Select ${name}` }),
		);
	}
}

describe("<SampleFileManager />", () => {
	beforeEach(() => {
		mockGetAccount(
			createFakeAccount({
				groups: [],
				permissions: createFakePermissions({ create_sample: true }),
			}),
		);
		mockFindInstruments([
			createFakeInstrument({
				groups: [createFakeGroupMinimal({ name: "Virology" })],
				serial: "M1",
			}),
		]);
	});

	it("says why there is no create action on a blocked file", async () => {
		await renderFiles([
			createFakeFile({ header, name: "owned.fastq.gz" }),
			createFakeFile({ name: "open.fastq.gz" }),
		]);

		expect(
			await screen.findByRole("button", { name: "Virology members only" }),
		).toHaveAccessibleDescription(
			"Only members of Virology can create samples from this file.",
		);
		expect(
			within(getRow("owned.fastq.gz")).queryByRole("button", {
				name: "create sample",
			}),
		).not.toBeInTheDocument();
		expect(
			within(getRow("open.fastq.gz")).getByRole("button", {
				name: "create sample",
			}),
		).toBeInTheDocument();
	});

	it("names the blocked mate on the other file of a pair", async () => {
		await renderFiles([
			createFakeFile({ header, name: "pair_R1.fastq.gz" }),
			createFakeFile({ name: "pair_R2.fastq.gz" }),
		]);

		expect(
			await screen.findByRole("button", {
				name: "Mate: Virology members only",
			}),
		).toHaveAccessibleDescription(
			"Only members of Virology can create samples from this file's mate, pair_R1.fastq.gz.",
		);
		expect(
			screen.queryByRole("button", { name: "create sample" }),
		).not.toBeInTheDocument();
	});

	it("shows the whole reason when the keyboard reaches a short note", async () => {
		await renderFiles([createFakeFile({ header, name: "owned.fastq.gz" })]);

		(
			await screen.findByRole("checkbox", { name: "Select owned.fastq.gz" })
		).focus();
		await userEvent.tab();

		expect(
			screen.getByRole("button", { name: "Virology members only" }),
		).toHaveFocus();
		expect(await screen.findByRole("tooltip")).toHaveTextContent(
			"Only members of Virology can create samples from this file.",
		);
	});

	it("counts the owning groups when there are several", async () => {
		mockFindInstruments([
			createFakeInstrument({
				groups: [
					createFakeGroupMinimal({ name: "Virology" }),
					createFakeGroupMinimal({ name: "Botany" }),
				],
				serial: "M1",
			}),
		]);
		await renderFiles([createFakeFile({ header, name: "owned.fastq.gz" })]);

		expect(
			await screen.findByRole("button", { name: "Members of 2 groups only" }),
		).toHaveAccessibleDescription(
			"Only members of Virology, Botany can create samples from this file.",
		);
	});

	it("states a blocked run once, and still marks blocked files outside it", async () => {
		await renderFiles(
			[
				createFakeFile({ header, name: "pair_R1.fastq.gz", run }),
				createFakeFile({ header, name: "other.fastq.gz", run }),
				createFakeFile({ name: "pair_R2.fastq.gz" }),
				createFakeFile({ header, name: "stray.fastq.gz" }),
			],
			{ runGroups: [runGroup, noRunGroup] },
		);

		expect(
			await screen.findAllByText(
				"Only members of Virology can create samples from this run.",
			),
		).toHaveLength(1);
		expect(screen.getAllByRole("button", { name: /members only/ })).toEqual([
			within(getRow("pair_R2.fastq.gz")).getByRole("button", {
				name: "Mate: Virology members only",
			}),
			within(getRow("stray.fastq.gz")).getByRole("button", {
				name: "Virology members only",
			}),
		]);
	});

	it("states a blocked run once in a list limited to it", async () => {
		mockGetRun(createFakeRun(run));
		await renderFiles(
			[
				createFakeFile({ header, name: "first.fastq.gz", run }),
				createFakeFile({ header, name: "second.fastq.gz", run }),
			],
			{ runId: run.id },
		);

		expect(
			await screen.findAllByText(
				"Only members of Virology can create samples from this run.",
			),
		).toHaveLength(1);
		expect(
			screen.queryByRole("button", { name: /members only/ }),
		).not.toBeInTheDocument();
	});

	it("leaves the notes out for a user who can't create samples", async () => {
		mockGetAccount(
			createFakeAccount({
				administratorRole: null,
				groups: [],
				permissions: createFakePermissions({ create_sample: false }),
			}),
		);
		await renderFiles(
			[
				createFakeFile({ header, name: "owned.fastq.gz", run }),
				createFakeFile({ header, name: "stray.fastq.gz" }),
			],
			{ runGroups: [runGroup, noRunGroup] },
		);

		expect(await screen.findByText("owned.fastq.gz")).toBeInTheDocument();
		expect(screen.queryByText(/members/)).not.toBeInTheDocument();
	});

	it("counts the selected files that can't be used", async () => {
		await renderFiles([
			createFakeFile({ header, name: "owned.fastq.gz" }),
			createFakeFile({ name: "open.fastq.gz" }),
		]);

		await select("owned.fastq.gz", "open.fastq.gz");

		expect(
			screen.getByRole("button", { name: "1 can't be used" }),
		).toBeInTheDocument();
		expect(screen.getByRole("status")).toHaveTextContent(
			"1 of 2 selected files can't be used. Only members of Virology can create samples from it.",
		);

		await userEvent.click(
			screen.getByRole("button", { name: "Create Samples" }),
		);

		expect(
			await screen.findByText("Review names and settings for 1 sample."),
		).toBeInTheDocument();
	});

	it("leaves out the mate of a blocked file", async () => {
		await renderFiles([
			createFakeFile({ header, name: "pair_R1.fastq.gz" }),
			createFakeFile({ name: "pair_R2.fastq.gz" }),
			createFakeFile({ name: "open.fastq.gz" }),
		]);

		// The blocked mate isn't selected, but the row action would still refuse.
		await select("pair_R2.fastq.gz", "open.fastq.gz");

		expect(screen.getByRole("status")).toHaveTextContent(
			"1 of 2 selected files can't be used. Only members of Virology can create samples from it or its mate.",
		);
	});

	it("explains instead of offering to create when every file is blocked", async () => {
		await renderFiles([
			createFakeFile({ header, name: "first.fastq.gz" }),
			createFakeFile({ header, name: "second.fastq.gz" }),
		]);

		await select("first.fastq.gz", "second.fastq.gz");

		expect(
			screen.getByRole("button", { name: "None can be used" }),
		).toBeInTheDocument();
		expect(screen.getByRole("status")).toHaveTextContent(
			"None of the selected files can be used. Only members of Virology can create samples from them.",
		);
		expect(
			screen.queryByRole("button", { name: "Create Samples" }),
		).not.toBeInTheDocument();
	});
});
