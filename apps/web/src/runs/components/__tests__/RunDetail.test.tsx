import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createFakeAccount } from "@tests/fake/account";
import { createFakeFile } from "@tests/fake/files";
import { createFakeGroupMinimal } from "@tests/fake/groups";
import { createFakeLabelNested } from "@tests/fake/labels";
import { createFakeInstrument, createFakeRun } from "@tests/fake/runs";
import { createFakeSampleMinimal } from "@tests/fake/samples";
import { createFakeUserNested } from "@tests/fake/user";
import { mockFindInstruments } from "@tests/server-fn/instruments";
import {
	mockClaimRun,
	mockFindRunSamples,
	mockGetRun,
	mockUpdateRun,
} from "@tests/server-fn/runs";
import { mockFindUploads } from "@tests/server-fn/uploads";
import { mockListUsers } from "@tests/server-fn/users";
import { renderRoute } from "@tests/setup";
import type { Instrument } from "@virtool/contracts";
import { beforeEach, describe, expect, it } from "vitest";

describe("<RunDetail />", () => {
	const group = createFakeGroupMinimal({ name: "Bench" });
	const instrument = createFakeInstrument({ name: "Hall MiSeq" });
	const run = createFakeRun({ instrument, name: "Spring" });

	beforeEach(() => {
		mockFindUploads([]);
	});

	it("links the count of unused files to the filtered Files page", async () => {
		mockGetRun(run);
		mockFindInstruments([instrument]);
		mockFindRunSamples([]);
		const findUploads = mockFindUploads([createFakeFile(), createFakeFile()]);

		await renderRoute(`/runs/${run.id}`);

		expect(
			await screen.findByRole("link", { name: "2 files" }),
		).toHaveAttribute("href", `/samples/files?run=${run.id}`);
		expect(findUploads).toHaveBeenCalledWith({
			data: expect.objectContaining({ runId: run.id, uploadType: "reads" }),
		});
	});

	it("shows no link when the run has no unused files", async () => {
		mockGetRun({ ...run, technician: createFakeUserNested() });
		mockFindInstruments([instrument]);
		mockFindRunSamples([]);

		await renderRoute(`/runs/${run.id}`);

		expect(await screen.findByText("None")).toBeInTheDocument();
	});

	it("shows the run and its samples", async () => {
		const sample = createFakeSampleMinimal({
			labels: [{ ...createFakeLabelNested(), name: "Greenhouse" }],
			libraryType: "amplicon",
			name: "Leaf",
		});
		mockGetRun(run);
		mockFindInstruments([instrument]);
		mockFindRunSamples([sample]);

		await renderRoute(`/runs/${run.id}`);

		expect(
			await screen.findByRole("heading", { name: /Spring/ }),
		).toBeInTheDocument();
		expect(screen.getByRole("link", { name: "Hall MiSeq" })).toHaveAttribute(
			"href",
			`/runs?instrument=${instrument.id}`,
		);
		expect(await screen.findByRole("link", { name: "Leaf" })).toHaveAttribute(
			"href",
			`/samples/${sample.id}`,
		);

		const row = screen.getByRole("row", { name: /Leaf/ });
		expect(within(row).getByText("Amplicon")).toBeInTheDocument();
		expect(within(row).getByText("Greenhouse")).toBeInTheDocument();
		expect(within(row).getByText("Pathoscope")).toBeInTheDocument();
		expect(screen.queryByText(/that you can't read/)).not.toBeInTheDocument();
	});

	it("says that a run has no samples yet", async () => {
		mockGetRun(run);
		mockFindInstruments([instrument]);
		mockFindRunSamples([]);

		await renderRoute(`/runs/${run.id}`);

		expect(await screen.findByText("No samples yet")).toBeInTheDocument();
		expect(
			screen.getByText("Samples made from this run's files show here."),
		).toBeInTheDocument();
		expect(screen.queryByText(/that you can't read/)).not.toBeInTheDocument();
	});

	it.each([
		{ count: 1, text: "This run has 1 sample that you can't read." },
		{ count: 3, text: "This run has 3 samples that you can't read." },
	])(
		"says that all $count of the samples are hidden",
		async ({ count, text }) => {
			mockGetRun(run);
			mockFindInstruments([instrument]);
			mockFindRunSamples([], count);

			await renderRoute(`/runs/${run.id}`);

			expect(
				await screen.findByText("No samples that you can read"),
			).toBeInTheDocument();
			expect(screen.getByText(text)).toBeInTheDocument();
			expect(screen.queryByText("No samples yet")).not.toBeInTheDocument();
		},
	);

	it.each([
		{ count: 1, text: "1 sample that you can't read" },
		{ count: 3, text: "3 samples that you can't read" },
	])(
		"says that $count samples are hidden beside the table",
		async ({ count, text }) => {
			mockGetRun(run);
			mockFindInstruments([instrument]);
			mockFindRunSamples([createFakeSampleMinimal({ name: "Leaf" })], count);

			await renderRoute(`/runs/${run.id}`);

			expect(
				await screen.findByRole("link", { name: "Leaf" }),
			).toBeInTheDocument();
			expect(screen.getByText(text)).toBeInTheDocument();
		},
	);

	it("attributes a detected run to an upload, dated by first seen", async () => {
		const firstSeenAt = new Date("2025-03-04T05:06:07.000Z");
		mockGetRun({ ...run, firstSeenAt });
		mockFindInstruments([instrument]);
		mockFindRunSamples([]);

		await renderRoute(`/runs/${run.id}`);

		expect(
			await screen.findByText(/uploaded a file from this run, first seen/),
		).toBeInTheDocument();
		expect(document.querySelector("time")).toHaveAttribute(
			"datetime",
			firstSeenAt.toISOString(),
		);
		expect(screen.queryByText(/^created/)).not.toBeInTheDocument();
	});

	it("says who created a declared run, and when", async () => {
		const createdAt = new Date("2025-03-04T05:06:07.000Z");
		mockGetRun({ ...run, createdAt, origin: "declared" });
		mockFindInstruments([instrument]);
		mockFindRunSamples([]);

		await renderRoute(`/runs/${run.id}`);

		expect(await screen.findByText(/^created/)).toBeInTheDocument();
		expect(document.querySelector("time")).toHaveAttribute(
			"datetime",
			createdAt.toISOString(),
		);
	});

	it("claims an unclaimed run for a member of an owning group", async () => {
		mockGetRun(run);
		mockFindInstruments([{ ...instrument, groups: [group] }]);
		mockFindRunSamples([]);
		const claimRun = mockClaimRun(run);

		await renderRoute(`/runs/${run.id}`, {
			account: createFakeAccount({ groups: [group] }),
		});
		await userEvent.click(await screen.findByRole("button", { name: "Claim" }));

		await waitFor(() =>
			expect(claimRun).toHaveBeenCalledWith({ data: { runId: run.id } }),
		);
	});

	it("says why users outside the owning groups can't claim the run", async () => {
		mockGetRun(run);
		mockFindInstruments([{ ...instrument, groups: [group] }]);
		mockFindRunSamples([]);

		await renderRoute(`/runs/${run.id}`, {
			account: createFakeAccount({ administratorRole: "full", groups: [] }),
		});

		expect(
			await screen.findByText("Only members of Bench can claim this run"),
		).toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: "Claim" }),
		).not.toBeInTheDocument();
	});

	it("says who can be technician of a run on an owned instrument", async () => {
		mockGetRun(run);
		mockFindInstruments([{ ...instrument, groups: [group] }]);
		mockFindRunSamples([]);
		mockListUsers([]);

		await renderRoute(`/runs/${run.id}`, {
			account: createFakeAccount({ groups: [group] }),
		});
		await userEvent.click(
			await screen.findByRole("button", { name: "modify" }),
		);

		expect(
			await screen.findByRole("combobox", { name: "Technician" }),
		).toHaveAccessibleDescription(
			"Only members of Bench can be the technician, because they own the instrument.",
		);
	});

	it("lets a user who can't change the technician save the name", async () => {
		mockGetRun(run);
		mockFindInstruments([{ ...instrument, groups: [group] }]);
		mockFindRunSamples([]);
		mockListUsers([]);
		const updateRun = mockUpdateRun(run);

		await renderRoute(`/runs/${run.id}`, {
			account: createFakeAccount({ administratorRole: null, groups: [] }),
		});
		await userEvent.click(
			await screen.findByRole("button", { name: "modify" }),
		);

		const technician = await screen.findByRole("combobox", {
			name: "Technician",
		});
		expect(technician).toBeDisabled();
		expect(technician).toHaveAccessibleDescription(
			"Only administrators, the current technician, and members of Bench can change the technician.",
		);

		const name = screen.getByRole("textbox", { name: "Name" });
		await userEvent.clear(name);
		await userEvent.type(name, "Autumn");
		await userEvent.click(screen.getByRole("button", { name: "Save" }));

		await waitFor(() =>
			expect(updateRun).toHaveBeenCalledWith({
				data: { runId: run.id, name: "Autumn", technicianId: undefined },
			}),
		);
	});

	it("keeps the technician disabled until the instruments load", async () => {
		let resolveInstruments: (instruments: Instrument[]) => void = () =>
			undefined;
		mockGetRun(run);
		mockFindInstruments([]).mockReturnValue(
			new Promise<Instrument[]>((resolve) => {
				resolveInstruments = resolve;
			}),
		);
		mockFindRunSamples([]);
		mockListUsers([]);

		await renderRoute(`/runs/${run.id}`);
		await userEvent.click(
			await screen.findByRole("button", { name: "modify" }),
		);

		const technician = await screen.findByRole("combobox", {
			name: "Technician",
		});
		expect(technician).toBeDisabled();
		expect(screen.getByRole("textbox", { name: "Name" })).toBeEnabled();

		resolveInstruments([instrument]);

		await waitFor(() => expect(technician).toBeEnabled());
	});

	it.each([
		{ administratorRole: null, isTechnician: true, who: "current technician" },
		{
			administratorRole: "base" as const,
			isTechnician: false,
			who: "administrator",
		},
	])(
		"lets the $who outside the owning groups change the technician",
		async ({ administratorRole, isTechnician }) => {
			const account = createFakeAccount({ administratorRole, groups: [] });
			mockGetRun({
				...run,
				technician: createFakeUserNested(
					isTechnician ? { id: account.id } : {},
				),
			});
			mockFindInstruments([{ ...instrument, groups: [group] }]);
			mockFindRunSamples([]);
			mockListUsers([]);

			await renderRoute(`/runs/${run.id}`, { account });
			await userEvent.click(
				await screen.findByRole("button", { name: "modify" }),
			);

			const technician = await screen.findByRole("combobox", {
				name: "Technician",
			});
			await waitFor(() => expect(technician).toBeEnabled());
			expect(technician).toHaveAccessibleDescription(
				"Only members of Bench can be the technician, because they own the instrument.",
			);
		},
	);

	it("sets the technician without sending the unchanged name", async () => {
		const technician = createFakeUserNested({ kind: "human", username: "bob" });
		mockGetRun(run);
		mockFindInstruments([instrument]);
		mockFindRunSamples([]);
		mockListUsers([technician]);
		const updateRun = mockUpdateRun(run);

		await renderRoute(`/runs/${run.id}`);
		await userEvent.click(
			await screen.findByRole("button", { name: "modify" }),
		);
		await userEvent.click(
			await screen.findByRole("combobox", { name: "Technician" }),
		);
		await userEvent.click(await screen.findByRole("option", { name: "bob" }));
		await userEvent.click(screen.getByRole("button", { name: "Save" }));

		await waitFor(() =>
			expect(updateRun).toHaveBeenCalledWith({
				data: { runId: run.id, name: undefined, technicianId: technician.id },
			}),
		);
	});
});
