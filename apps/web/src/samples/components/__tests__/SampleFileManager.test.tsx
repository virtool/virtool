import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createFakeAccount } from "@tests/fake/account";
import { createFakeFile } from "@tests/fake/files";
import { createFakeGroupMinimal } from "@tests/fake/groups";
import { createFakePermissions } from "@tests/fake/permissions";
import { createFakeInstrument } from "@tests/fake/runs";
import { mockFindInstruments } from "@tests/server-fn/instruments";
import { mockFindUploads } from "@tests/server-fn/uploads";
import { mockGetAccount } from "@tests/server-fn/users";
import { renderWithRouter } from "@tests/setup";
import type { Upload } from "@virtool/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import SampleFileManager from "../SampleFileManager";

const header = {
	flowcell: "000000000-A1B2C",
	instrument: "M1",
	lane: 1,
	readSide: null,
	runNumber: 7,
};

async function renderFiles(files: Upload[]) {
	mockFindUploads(files);

	await renderWithRouter(
		<SampleFileManager
			direction="descending"
			labels={[]}
			onClearRun={vi.fn()}
			page={1}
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
			await screen.findByText(
				"Only members of Virology can create samples from this file.",
			),
		).toBeInTheDocument();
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
			await screen.findByText(
				"Only members of Virology can create samples from this file's mate, pair_R1.fastq.gz.",
			),
		).toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: "create sample" }),
		).not.toBeInTheDocument();
	});

	it("counts the selected files that can't be used", async () => {
		await renderFiles([
			createFakeFile({ header, name: "owned.fastq.gz" }),
			createFakeFile({ name: "open.fastq.gz" }),
		]);

		await select("owned.fastq.gz", "open.fastq.gz");

		expect(
			screen.getByText(
				"1 of 2 selected files can't be used. Only members of Virology can create samples from it.",
			),
		).toHaveAttribute("role", "status");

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

		expect(
			screen.getByText(
				"1 of 2 selected files can't be used. Only members of Virology can create samples from it or its mate.",
			),
		).toBeInTheDocument();
	});

	it("explains instead of offering to create when every file is blocked", async () => {
		await renderFiles([
			createFakeFile({ header, name: "first.fastq.gz" }),
			createFakeFile({ header, name: "second.fastq.gz" }),
		]);

		await select("first.fastq.gz", "second.fastq.gz");

		expect(
			screen.getByText(
				"None of the selected files can be used. Only members of Virology can create samples from them.",
			),
		).toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: "Create Samples" }),
		).not.toBeInTheDocument();
	});

	it("links each file to its run", async () => {
		await renderFiles([
			createFakeFile({
				name: "run.fastq.gz",
				run: { id: 5, name: "M1_7_000000000-A1B2C" },
			}),
		]);

		await waitFor(() =>
			expect(
				screen.getByRole("link", { name: "M1_7_000000000-A1B2C" }),
			).toHaveAttribute("href", "/runs/5"),
		);
		expect(
			screen.getByRole("columnheader", { name: "Run" }),
		).toBeInTheDocument();
	});
});
