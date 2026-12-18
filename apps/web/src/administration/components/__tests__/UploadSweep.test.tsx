import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createFakeSettings } from "@tests/fake/administrator";
import { mockSettingsStore } from "@tests/server-fn/settings";
import { renderWithProviders } from "@tests/setup";
import { describe, expect, it } from "vitest";

const { default: UploadSweep } = await import("../UploadSweep");

describe("<UploadSweep>", () => {
	it("saves the entered age", async () => {
		const { updateSettings } = mockSettingsStore(createFakeSettings());

		renderWithProviders(<UploadSweep />);

		const field = await screen.findByLabelText("Age limit (days)");
		expect(field).toHaveValue(30);

		await userEvent.clear(field);
		await userEvent.type(field, "60");
		await userEvent.click(screen.getByRole("button", { name: "Save" }));

		await waitFor(() =>
			expect(updateSettings).toHaveBeenCalledWith({
				data: { uploadSweepAgeDays: 60 },
			}),
		);
	});

	it.each(["6", "366"])("refuses an age of %s days", async (age) => {
		const { updateSettings } = mockSettingsStore(createFakeSettings());

		renderWithProviders(<UploadSweep />);

		const field = await screen.findByLabelText("Age limit (days)");
		await userEvent.clear(field);
		await userEvent.type(field, age);
		await userEvent.click(screen.getByRole("button", { name: "Save" }));

		expect(
			await screen.findByText("The age must be from 7 to 365 days."),
		).toBeVisible();
		expect(updateSettings).not.toHaveBeenCalled();
	});

	it("turns the sweep off and on", async () => {
		const { updateSettings } = mockSettingsStore(createFakeSettings());

		renderWithProviders(<UploadSweep />);

		const checkbox = await screen.findByRole("checkbox", {
			name: /Delete abandoned uploads/,
		});
		expect(checkbox).toBeChecked();

		await userEvent.click(checkbox);

		await waitFor(() => expect(checkbox).not.toBeChecked());
		expect(updateSettings).toHaveBeenLastCalledWith({
			data: { uploadSweepEnabled: false },
		});
		expect(screen.queryByLabelText("Age limit (days)")).not.toBeInTheDocument();

		await userEvent.click(checkbox);

		await waitFor(() => expect(checkbox).toBeChecked());
		expect(updateSettings).toHaveBeenLastCalledWith({
			data: { uploadSweepEnabled: true },
		});
	});
});
