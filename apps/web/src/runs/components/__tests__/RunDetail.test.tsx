import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createFakeAccount } from "@tests/fake/account";
import { createFakeGroupMinimal } from "@tests/fake/groups";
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
import { mockListUsers } from "@tests/server-fn/users";
import { renderRoute } from "@tests/setup";
import { describe, expect, it } from "vitest";

describe("<RunDetail />", () => {
	const group = createFakeGroupMinimal({ name: "Bench" });
	const instrument = createFakeInstrument({ name: "Hall MiSeq" });
	const run = createFakeRun({ instrument, name: "Spring" });

	it("shows the run and its samples", async () => {
		const sample = createFakeSampleMinimal({ name: "Leaf" });
		mockGetRun(run);
		mockFindInstruments([instrument]);
		mockFindRunSamples([sample]);

		await renderRoute(`/runs/${run.id}`);

		expect(
			await screen.findByRole("heading", { name: /Spring/ }),
		).toBeInTheDocument();
		expect(screen.getByText("Hall MiSeq")).toBeInTheDocument();
		expect(screen.getByText("Detected")).toBeInTheDocument();
		expect(await screen.findByRole("link", { name: "Leaf" })).toHaveAttribute(
			"href",
			`/samples/${sample.id}`,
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

	it("hides the claim button from users outside the owning groups", async () => {
		mockGetRun(run);
		const findInstruments = mockFindInstruments([
			{ ...instrument, groups: [group] },
		]);
		mockFindRunSamples([]);

		await renderRoute(`/runs/${run.id}`, {
			account: createFakeAccount({ administratorRole: "full", groups: [] }),
		});

		expect(await screen.findByText("No samples")).toBeInTheDocument();
		await waitFor(() => expect(findInstruments).toHaveResolved());
		expect(
			screen.queryByRole("button", { name: "Claim" }),
		).not.toBeInTheDocument();
	});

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
