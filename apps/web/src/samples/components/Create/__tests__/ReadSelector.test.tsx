import type { InfiniteData } from "@tanstack/react-query";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createFakeAccount } from "@tests/fake/account";
import { createFakeFile } from "@tests/fake/files";
import { createFakeGroupMinimal } from "@tests/fake/groups";
import { createFakeInstrument } from "@tests/fake/runs";
import { mockFindInstruments } from "@tests/server-fn/instruments";
import { mockFindUploads } from "@tests/server-fn/uploads";
import { mockGetAccount } from "@tests/server-fn/users";
import { renderWithProviders } from "@tests/setup";
import type { Upload, UploadSearchResult } from "@virtool/contracts";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import ReadSelector from "../ReadSelector";

function makeData(files: Upload[]): InfiniteData<UploadSearchResult> {
	return {
		pages: [
			{
				foundCount: files.length,
				page: 1,
				pageCount: 1,
				perPage: 25,
				runGroups: null,
				totalCount: files.length,
				items: files,
			},
		],
		pageParams: [1],
	};
}

function Harness({
	files,
	initialSelected = [],
}: {
	files: Upload[];
	initialSelected?: number[];
}) {
	const [selected, setSelected] = useState(initialSelected);

	return (
		<ReadSelector
			data={makeData(files)}
			isFetchingNextPage={false}
			fetchNextPage={vi.fn()}
			isPending={false}
			selected={selected}
			onSelect={setSelected}
		/>
	);
}

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The list button (single or pair) whose accessible name contains `name`. */
function rowButton(name: string): HTMLElement {
	return screen.getByRole("button", { name: new RegExp(escapeRegExp(name)) });
}

async function setMode(name: "Auto-pair" | "Manual"): Promise<void> {
	await userEvent.click(
		screen.getByRole("button", { name: /^(Auto-pair|Manual)$/ }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: new RegExp(name) }),
	);
}

describe("<ReadSelector>", () => {
	it("trims the search term without changing what was typed", async () => {
		const alpha = createFakeFile({ name: "alpha.fastq.gz" });
		const beta = createFakeFile({ name: "beta.fastq.gz" });
		mockFindUploads([alpha, beta]);

		renderWithProviders(<Harness files={[alpha, beta]} />);

		const input = screen.getByRole("textbox", { name: "Search read files" });
		await userEvent.type(input, "   ");

		expect(rowButton(alpha.name)).toBeInTheDocument();
		expect(rowButton(beta.name)).toBeInTheDocument();

		await userEvent.clear(input);
		await userEvent.type(input, "  alpha  ");

		expect(input).toHaveValue("  alpha  ");
		expect(rowButton(alpha.name)).toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: new RegExp(beta.name) }),
		).not.toBeInTheDocument();
	});

	it("defaults to Auto-pair mode, which has no swap control", () => {
		const files = [
			createFakeFile({ name: "alpha.fastq.gz" }),
			createFakeFile({ name: "beta.fastq.gz" }),
		];
		mockFindUploads(files);
		renderWithProviders(<Harness files={files} />);

		expect(
			screen.getByRole("button", { name: /^(Auto-pair|Manual)$/ }),
		).toMatchTextContent("Auto-pair");
		expect(
			screen.queryByRole("button", { name: /swap reads/i }),
		).not.toBeInTheDocument();
	});

	describe("runs", () => {
		function createRunFile(name: string, instrument: string, runId: number) {
			return createFakeFile({
				header: {
					flowcell: "000000000-A1B2C",
					instrument,
					lane: 1,
					readSide: null,
					runNumber: runId,
				},
				name,
				run: { id: runId, name: `Run ${runId}` },
			});
		}

		it("groups files by run and pairs them within it", async () => {
			const files = [
				createRunFile("leaf_R1.fastq.gz", "M1", 1),
				createRunFile("leaf_R1.fastq.gz", "M1", 2),
				createRunFile("leaf_R2.fastq.gz", "M1", 1),
				createRunFile("leaf_R2.fastq.gz", "M1", 2),
				createFakeFile({ name: "other.fastq.gz" }),
			];
			mockFindUploads(files);

			renderWithProviders(<Harness files={files} />);

			expect(
				screen
					.getAllByRole("heading", { level: 3 })
					.map((heading) => heading.textContent),
			).toEqual(["Run 1", "Run 2", "No run detected"]);
			expect(screen.getAllByRole("button", { name: /leaf_R1/ })).toHaveLength(
				2,
			);
		});

		it("disables files from an instrument that the user's groups don't own", async () => {
			const files = [
				createRunFile("owned.fastq.gz", "M1", 1),
				createRunFile("open.fastq.gz", "M2", 2),
			];
			mockFindUploads(files);
			mockGetAccount(createFakeAccount({ groups: [] }));
			mockFindInstruments([
				createFakeInstrument({
					groups: [createFakeGroupMinimal({ name: "Bench" })],
					serial: "M1",
				}),
				createFakeInstrument({ serial: "M2" }),
			]);

			renderWithProviders(<Harness files={files} />);

			expect(
				await screen.findByText(/Only members of Bench can/),
			).toBeInTheDocument();
			expect(rowButton("owned.fastq.gz")).toBeDisabled();
			expect(rowButton("open.fastq.gz")).toBeEnabled();
		});
	});

	describe("Auto-pair mode", () => {
		it("replaces the selection with a single file on click", async () => {
			const firstFile = createFakeFile({ name: "alpha.fastq.gz" });
			const secondFile = createFakeFile({ name: "beta.fastq.gz" });
			const files = [firstFile, secondFile];

			mockFindUploads(files);

			renderWithProviders(<Harness files={files} />);

			await userEvent.click(rowButton(firstFile.name));
			expect(within(rowButton(firstFile.name)).getByText("LEFT")).toBeVisible();
			expect(screen.getByText("Unpaired")).toBeInTheDocument();

			// A second click replaces rather than accumulates.
			await userEvent.click(rowButton(secondFile.name));
			expect(rowButton(firstFile.name)).toHaveAttribute(
				"aria-pressed",
				"false",
			);
			expect(
				within(rowButton(secondFile.name)).getByText("LEFT"),
			).toBeVisible();
			expect(screen.getByText("Unpaired")).toBeInTheDocument();
		});

		it("selects a detected pair with one click, assigning LEFT and RIGHT", async () => {
			const r1 = createFakeFile({ name: "sample_R1.fastq.gz" });
			const r2 = createFakeFile({ name: "sample_R2.fastq.gz" });
			mockFindUploads([r1, r2]);

			renderWithProviders(<Harness files={[r1, r2]} />);

			// A detected pair renders as a single row.
			const pair = rowButton(r1.name);
			await userEvent.click(pair);

			expect(within(pair).getByText("LEFT")).toBeVisible();
			expect(within(pair).getByText("RIGHT")).toBeVisible();
			expect(screen.getByText("Paired")).toBeInTheDocument();
		});

		it("clears the selection when the selected row is clicked again", async () => {
			const file = createFakeFile({ name: "alpha.fastq.gz" });
			mockFindUploads([file]);

			renderWithProviders(<Harness files={[file]} />);

			await userEvent.click(rowButton(file.name));
			expect(rowButton(file.name)).toHaveAttribute("aria-pressed", "true");

			await userEvent.click(rowButton(file.name));
			expect(rowButton(file.name)).toHaveAttribute("aria-pressed", "false");
			expect(screen.queryByText("Unpaired")).not.toBeInTheDocument();
		});
	});

	describe("Manual mode", () => {
		it("toggles up to two files, ignoring a third and supporting unselect", async () => {
			const firstFile = createFakeFile({ name: "alpha.fastq.gz" });
			const secondFile = createFakeFile({ name: "beta.fastq.gz" });
			const thirdFile = createFakeFile({ name: "gamma.fastq.gz" });
			const files = [firstFile, secondFile, thirdFile];

			mockFindUploads(files);

			renderWithProviders(<Harness files={files} />);
			await setMode("Manual");

			await userEvent.click(rowButton(firstFile.name));
			await userEvent.click(rowButton(secondFile.name));
			expect(screen.getByText("Paired")).toBeInTheDocument();

			// The third click is a quiet no-op — the file stays unselected.
			await userEvent.click(rowButton(thirdFile.name));
			expect(rowButton(thirdFile.name)).toHaveAttribute(
				"aria-pressed",
				"false",
			);
			expect(screen.getByText("Paired")).toBeInTheDocument();

			// Unselecting frees a slot for the third file.
			await userEvent.click(rowButton(secondFile.name));
			expect(rowButton(secondFile.name)).toHaveAttribute(
				"aria-pressed",
				"false",
			);
			await userEvent.click(rowButton(thirdFile.name));
			expect(rowButton(thirdFile.name)).toHaveAttribute("aria-pressed", "true");
		});

		it("swaps the LEFT and RIGHT reads", async () => {
			const firstFile = createFakeFile({ name: "alpha.fastq.gz" });
			const secondFile = createFakeFile({ name: "beta.fastq.gz" });
			const files = [firstFile, secondFile];

			mockFindUploads(files);

			renderWithProviders(<Harness files={files} />);
			await setMode("Manual");

			await userEvent.click(rowButton(firstFile.name));
			await userEvent.click(rowButton(secondFile.name));

			expect(within(rowButton(firstFile.name)).getByText("LEFT")).toBeVisible();
			expect(
				within(rowButton(secondFile.name)).getByText("RIGHT"),
			).toBeVisible();

			await userEvent.click(
				screen.getByRole("button", { name: /swap reads/i }),
			);

			expect(
				within(rowButton(firstFile.name)).getByText("RIGHT"),
			).toBeVisible();
			expect(
				within(rowButton(secondFile.name)).getByText("LEFT"),
			).toBeVisible();
		});

		it("warns, without blocking, when a file sits in the wrong slot by name", async () => {
			// An R2 file selected first lands in the LEFT slot — a mismatch.
			const r2 = createFakeFile({ name: "sample_R2.fastq.gz" });
			mockFindUploads([r2]);

			renderWithProviders(<Harness files={[r2]} />);
			await setMode("Manual");

			expect(screen.queryByText(/belongs in the other slot/i)).toBeNull();

			await userEvent.click(rowButton(r2.name));

			// Warned, but the selection still went through.
			expect(
				screen.getByText(/belongs in the other slot/i),
			).toBeInTheDocument();
			expect(rowButton(r2.name)).toHaveAttribute("aria-pressed", "true");
		});
	});

	describe("mode switching", () => {
		it("keeps the selection across a switch to Manual, which splits the pair", async () => {
			const r1 = createFakeFile({ name: "sample_R1.fastq.gz" });
			const r2 = createFakeFile({ name: "sample_R2.fastq.gz" });
			mockFindUploads([r1, r2]);

			renderWithProviders(<Harness files={[r1, r2]} />);

			// Pick the pair in Auto-pair.
			await userEvent.click(rowButton(r1.name));
			expect(screen.getByText("Paired")).toBeInTheDocument();

			await setMode("Manual");

			// Still paired, with LEFT/RIGHT preserved on the now-flat rows. Manual
			// mode gives each mate its own selectable row.
			expect(rowButton(r1.name)).not.toBe(rowButton(r2.name));
			expect(screen.getByText("Paired")).toBeInTheDocument();
			expect(within(rowButton(r1.name)).getByText("LEFT")).toBeVisible();
			expect(within(rowButton(r2.name)).getByText("RIGHT")).toBeVisible();
		});

		it("shows a hand-picked pair as two badged rows back in Auto-pair", async () => {
			// Two files that do not auto-pair.
			const firstFile = createFakeFile({ name: "alpha.fastq.gz" });
			const secondFile = createFakeFile({ name: "beta.fastq.gz" });
			const files = [firstFile, secondFile];

			mockFindUploads(files);

			renderWithProviders(<Harness files={files} />);
			await setMode("Manual");

			await userEvent.click(rowButton(firstFile.name));
			await userEvent.click(rowButton(secondFile.name));

			await setMode("Auto-pair");

			// They render as two separate single rows, each keeping its badge, and
			// the slots stay filled.
			expect(within(rowButton(firstFile.name)).getByText("LEFT")).toBeVisible();
			expect(
				within(rowButton(secondFile.name)).getByText("RIGHT"),
			).toBeVisible();
			expect(screen.getByText("Paired")).toBeInTheDocument();

			// The first Auto-pair click applies replace and collapses to one.
			await userEvent.click(rowButton(firstFile.name));
			expect(rowButton(secondFile.name)).toHaveAttribute(
				"aria-pressed",
				"false",
			);
			expect(screen.getByText("Unpaired")).toBeInTheDocument();
		});
	});

	it("resets the selection and search term", async () => {
		const firstFile = createFakeFile({ name: "alpha.fastq.gz" });
		const secondFile = createFakeFile({ name: "beta.fastq.gz" });
		const files = [firstFile, secondFile];

		mockFindUploads(files);

		renderWithProviders(<Harness files={files} />);
		await setMode("Manual");

		await userEvent.click(rowButton(firstFile.name));
		await userEvent.click(rowButton(secondFile.name));
		expect(screen.getByText("Paired")).toBeInTheDocument();

		await userEvent.click(screen.getByRole("button", { name: /reset/i }));

		expect(screen.queryByText("Paired")).not.toBeInTheDocument();
		expect(screen.queryAllByRole("button", { pressed: true })).toHaveLength(0);
	});

	it("notifies the user when a selected file is no longer available", async () => {
		const available = [createFakeFile()];
		// The validation query no longer returns the previously selected id.
		mockFindUploads(available);

		renderWithProviders(
			<Harness files={available} initialSelected={[999999]} />,
		);

		await waitFor(() =>
			expect(
				screen.getByText(/no longer available and was removed/i),
			).toBeInTheDocument(),
		);
	});
});
