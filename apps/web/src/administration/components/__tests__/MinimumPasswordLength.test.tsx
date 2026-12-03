import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createFakeSettings } from "@tests/fake/administrator";
import { mockSettingsStore } from "@tests/server-fn/settings";
import { renderWithProviders } from "@tests/setup";
import { describe, expect, it } from "vitest";

const { default: MinimumPasswordLength } = await import(
	"../MinimumPasswordLength"
);

describe("<MinimumPasswordLength>", () => {
	it("saves the entered minimum", async () => {
		const { updateSettings } = mockSettingsStore(
			createFakeSettings({ minimumPasswordLength: 15 }),
		);

		renderWithProviders(<MinimumPasswordLength />);

		const field = await screen.findByLabelText("Minimum (characters)");
		expect(field).toHaveValue(15);
		await userEvent.clear(field);
		await userEvent.type(field, "20");
		await userEvent.click(screen.getByRole("button", { name: "Save" }));

		await waitFor(() =>
			expect(updateSettings).toHaveBeenCalledWith({
				data: { minimumPasswordLength: 20 },
			}),
		);
	});

	it.each(["7", "65"])("refuses a minimum of %s", async (value) => {
		const { updateSettings } = mockSettingsStore(
			createFakeSettings({ minimumPasswordLength: 15 }),
		);

		renderWithProviders(<MinimumPasswordLength />);

		const field = await screen.findByLabelText("Minimum (characters)");
		await userEvent.clear(field);
		await userEvent.type(field, value);
		await userEvent.click(screen.getByRole("button", { name: "Save" }));

		expect(
			await screen.findByText("The minimum must be from 8 to 64 characters."),
		).toBeVisible();
		expect(updateSettings).not.toHaveBeenCalled();
	});
});
