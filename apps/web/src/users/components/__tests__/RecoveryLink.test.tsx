import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { mockIssueAdministratorRecovery } from "@tests/server-fn/recovery";
import { renderWithProviders } from "@tests/setup";
import RecoveryLink from "@users/components/RecoveryLink";
import { describe, expect, it } from "vitest";

describe("<RecoveryLink />", () => {
	it("doesn't show an emailed link to the administrator", async () => {
		const issue = mockIssueAdministratorRecovery("queued");
		renderWithProviders(<RecoveryLink userId={7} />);

		await userEvent.click(
			screen.getByRole("button", { name: "Create reset link" }),
		);

		expect(await screen.findByRole("status")).toHaveTextContent(
			"Password reset email sent to the user.",
		);
		expect(issue).toHaveBeenCalledWith({ data: { userId: 7 } });
		expect(screen.queryByLabelText("Password reset link")).toBeNull();
	});

	it("shows a link that couldn't be emailed", async () => {
		mockIssueAdministratorRecovery("copy_only");
		renderWithProviders(<RecoveryLink userId={7} />);

		await userEvent.click(
			screen.getByRole("button", { name: "Create reset link" }),
		);

		expect(await screen.findByLabelText("Password reset link")).toHaveValue(
			"https://virtool.test/recover#token=secret&purpose=administrator_recovery",
		);
	});
});
