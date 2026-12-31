import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createFakeAccount } from "@tests/fake/account";
import { createFakeGroup } from "@tests/fake/groups";
import { createFakeInstrument } from "@tests/fake/runs";
import { mockListGroups } from "@tests/server-fn/groups";
import {
	mockFindInstruments,
	mockUpdateInstrument,
} from "@tests/server-fn/instruments";
import { renderRoute } from "@tests/setup";
import { describe, expect, it } from "vitest";

describe("<InstrumentList />", () => {
	it("lists instruments and assigns an owning group", async () => {
		const core = createFakeGroup({ name: "Core" });
		const bench = createFakeGroup({ name: "Bench" });
		const instrument = createFakeInstrument({
			groups: [core],
			model: "MiSeq",
			name: "Hall",
			runCount: 12,
		});
		mockFindInstruments([instrument]);
		mockListGroups([bench, core]);
		const updateInstrument = mockUpdateInstrument(instrument);

		await renderRoute("/runs/instruments", {
			account: createFakeAccount({ administratorRole: "base" }),
		});

		expect(await screen.findByText(instrument.serial)).toBeInTheDocument();
		expect(screen.getByText("Core")).toBeInTheDocument();
		expect(
			screen.getByRole("link", { name: "12 runs from Hall" }),
		).toHaveAttribute("href", `/runs?instrument=${instrument.id}`);

		await userEvent.click(screen.getByRole("button", { name: "Edit Hall" }));
		const model = await screen.findByRole("textbox", { name: "Model" });
		await userEvent.clear(model);
		await userEvent.type(model, "MiSeq Dx");
		await userEvent.click(
			screen.getByRole("combobox", { name: "Owning Groups" }),
		);
		await userEvent.click(await screen.findByRole("option", { name: "Bench" }));
		await userEvent.click(screen.getByRole("button", { name: "Save" }));

		await waitFor(() =>
			expect(updateInstrument).toHaveBeenCalledWith({
				data: {
					groups: [core.id, bench.id],
					instrumentId: instrument.id,
					model: "MiSeq Dx",
					name: "Hall",
				},
			}),
		);
	});

	it("shows each owning group separately", async () => {
		mockFindInstruments([
			createFakeInstrument({
				groups: [
					createFakeGroup({ name: "Bench" }),
					createFakeGroup({ name: "Core" }),
				],
			}),
		]);

		await renderRoute("/runs/instruments");

		expect(await screen.findByText("Bench")).toBeInTheDocument();
		expect(screen.getByText("Core")).toBeInTheDocument();
	});

	it("says when the model is unknown", async () => {
		mockFindInstruments([createFakeInstrument({ model: null })]);

		await renderRoute("/runs/instruments");

		expect(
			await screen.findByRole("cell", { name: "Unknown" }),
		).toBeInTheDocument();
	});

	it("doesn't let other users change the owning groups", async () => {
		const instrument = createFakeInstrument({ model: "MiSeq", name: "Hall" });
		mockFindInstruments([instrument]);
		mockListGroups([]);
		const updateInstrument = mockUpdateInstrument(instrument);

		await renderRoute("/runs/instruments", {
			account: createFakeAccount({ administratorRole: null }),
		});
		await userEvent.click(
			await screen.findByRole("button", { name: "Edit Hall" }),
		);
		await screen.findByRole("textbox", { name: "Model" });

		expect(
			screen.queryByRole("combobox", { name: "Owning Groups" }),
		).not.toBeInTheDocument();

		await userEvent.click(screen.getByRole("button", { name: "Save" }));

		await waitFor(() =>
			expect(updateInstrument).toHaveBeenCalledWith({
				data: {
					groups: undefined,
					instrumentId: instrument.id,
					model: "MiSeq",
					name: "Hall",
				},
			}),
		);
	});
});
