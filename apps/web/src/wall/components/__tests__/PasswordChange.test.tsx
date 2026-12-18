import { accountQueryKeys } from "@account/keys";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createFakeAccount } from "@tests/fake/account";
import {
	mockGetAccount,
	mockGetAccountPasswordChangeRequired,
	userServerFnMocks,
} from "@tests/server-fn/users";
import { renderRoute } from "@tests/setup";
import { CLIENT_ERROR_NAME } from "@virtool/contracts";
import { describe, expect, it } from "vitest";

const NEW_PASSWORD = "a much longer password";

async function renderPasswordChange() {
	mockGetAccountPasswordChangeRequired();
	const result = await renderRoute("/password-change?redirect=%2Fsamples", {
		seed: (queryClient) => {
			queryClient.removeQueries({ queryKey: accountQueryKeys.all() });
		},
	});
	await screen.findByRole("heading", { name: "Change your password" });
	return result;
}

async function submit(confirmation = NEW_PASSWORD) {
	// The current password is shorter than the minimum on purpose.
	await userEvent.type(screen.getByLabelText("Current password"), "short");
	await userEvent.type(screen.getByLabelText("New password"), NEW_PASSWORD);
	await userEvent.type(
		screen.getByLabelText("Confirm new password"),
		confirmation,
	);
	await userEvent.click(
		screen.getByRole("button", { name: "Change password" }),
	);
}

describe("<PasswordChange />", () => {
	it("accepts a short current password and continues to the redirect", async () => {
		const { router } = await renderPasswordChange();
		userServerFnMocks.changeRequiredPasswordFn.mockImplementation(async () => {
			mockGetAccount(createFakeAccount());
		});

		await submit();

		await waitFor(() =>
			expect(router.state.location.pathname).toBe("/samples"),
		);
		expect(userServerFnMocks.changeRequiredPasswordFn).toHaveBeenCalledWith({
			data: { oldPassword: "short", password: NEW_PASSWORD },
		});
	});

	it("shows why the server refused the change", async () => {
		await renderPasswordChange();
		userServerFnMocks.changeRequiredPasswordFn.mockRejectedValue(
			Object.assign(new Error("Invalid credentials"), {
				name: CLIENT_ERROR_NAME,
				status: 400,
			}),
		);

		await submit();

		expect(await screen.findByText("Invalid credentials")).toBeInTheDocument();
	});

	it("refuses a confirmation that does not match", async () => {
		await renderPasswordChange();

		await submit("something else entirely");

		expect(
			await screen.findByText("The passwords do not match"),
		).toBeInTheDocument();
		expect(userServerFnMocks.changeRequiredPasswordFn).not.toHaveBeenCalled();
	});
});
