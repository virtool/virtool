import { reloadPage } from "@app/navigation";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { authServerFnMocks } from "@tests/server-fn/auth";
import { recoveryServerFnMocks } from "@tests/server-fn/recovery";
import { renderWithRouter } from "@tests/setup";

import {
	CLIENT_ERROR_NAME,
	UNAUTHORIZED_ERROR_NAME,
	UNAVAILABLE_MESSAGE,
} from "@virtool/contracts";
import EmailVerificationWall from "@wall/components/EmailVerificationWall";
import RecoveryWall from "@wall/components/RecoveryWall";
import { beforeEach, expect, it, vi } from "vitest";

vi.mock("@app/navigation", () => ({ reloadPage: vi.fn() }));

const token = "a".repeat(64);

beforeEach(() => {
	vi.clearAllMocks();
	window.history.replaceState({}, "", "/");
	window.sessionStorage.clear();
});

it("removes a recovery bearer token before inspecting it", async () => {
	window.history.replaceState(
		{},
		"",
		`/recover#token=${token}&purpose=password_recovery`,
	);
	let requestUrl = "";
	recoveryServerFnMocks.inspectPasswordRecoveryFn.mockImplementation(
		async () => {
			requestUrl = window.location.href;
			return { status: "usable" };
		},
	);

	await renderWithRouter(<RecoveryWall />, "/recover");
	await screen.findByRole("heading", { name: "Choose a new password" });

	expect(requestUrl).toBe(`${location.origin}/recover`);
	expect(window.location.hash).toBe("");
	expect(window.location.search).toBe("");
	expect(recoveryServerFnMocks.inspectPasswordRecoveryFn).toHaveBeenCalledWith({
		data: { token, purpose: "password_recovery" },
	});
});

it("removes a verification bearer token before inspecting it", async () => {
	window.history.replaceState({}, "", `/verify-email?token=${token}`);
	let requestUrl = "";
	recoveryServerFnMocks.inspectEmailVerificationFn.mockImplementation(
		async () => {
			requestUrl = window.location.href;
			return { status: "current" };
		},
	);
	recoveryServerFnMocks.verifyCurrentEmailFn.mockResolvedValue({
		status: "verified",
	});

	await renderWithRouter(<EmailVerificationWall />, "/verify-email");
	await screen.findByRole("heading", { name: "Email verified" });

	expect(requestUrl).toBe(`${location.origin}/verify-email`);
	expect(window.location.search).toBe("");
	expect(recoveryServerFnMocks.verifyCurrentEmailFn).toHaveBeenCalledWith({
		data: { token },
	});
});

it("keeps a signed-out email-change link for after sign-in", async () => {
	window.history.replaceState({}, "", `/verify-email?token=${token}`);
	recoveryServerFnMocks.inspectEmailVerificationFn.mockResolvedValue({
		status: "change",
	});
	recoveryServerFnMocks.completeAccountEmailChangeFn.mockRejectedValue(
		Object.assign(new Error("Unauthorized"), { name: UNAUTHORIZED_ERROR_NAME }),
	);

	await renderWithRouter(<EmailVerificationWall />, "/verify-email");
	await screen.findByRole("heading", { name: "Sign in to change your email" });

	expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute(
		"href",
		"/login?redirect=%2Fverify-email",
	);
	expect(window.sessionStorage.getItem("vt-pending-email-change")).toBe(token);
});

it("completes a kept email-change link after sign-in", async () => {
	window.sessionStorage.setItem("vt-pending-email-change", token);
	window.history.replaceState({}, "", "/verify-email");
	recoveryServerFnMocks.inspectEmailVerificationFn.mockResolvedValue({
		status: "change",
	});
	recoveryServerFnMocks.completeAccountEmailChangeFn.mockResolvedValue({
		status: "verified",
	});

	await renderWithRouter(<EmailVerificationWall />, "/verify-email");
	await screen.findByRole("heading", { name: "Email verified" });

	expect(
		recoveryServerFnMocks.completeAccountEmailChangeFn,
	).toHaveBeenCalledWith({ data: { token } });
	expect(window.sessionStorage.getItem("vt-pending-email-change")).toBeNull();
});

it("keeps a resumed email-change link when verification is interrupted", async () => {
	window.sessionStorage.setItem("vt-pending-email-change", token);
	window.history.replaceState({}, "", "/verify-email");
	recoveryServerFnMocks.inspectEmailVerificationFn.mockRejectedValue(
		new Error("Network error"),
	);

	await renderWithRouter(<EmailVerificationWall />, "/verify-email");
	await screen.findByRole("heading", { name: "Verification interrupted" });

	expect(window.sessionStorage.getItem("vt-pending-email-change")).toBe(token);
});

it("drops a kept email-change link when another link is opened", async () => {
	const otherToken = "b".repeat(64);
	window.sessionStorage.setItem("vt-pending-email-change", token);
	window.history.replaceState({}, "", `/verify-email?token=${otherToken}`);
	recoveryServerFnMocks.inspectEmailVerificationFn.mockRejectedValue(
		new Error("Network error"),
	);

	await renderWithRouter(<EmailVerificationWall />, "/verify-email");
	await screen.findByRole("heading", { name: "Verification interrupted" });

	expect(recoveryServerFnMocks.inspectEmailVerificationFn).toHaveBeenCalledWith(
		{
			data: { token: otherToken },
		},
	);
	expect(window.sessionStorage.getItem("vt-pending-email-change")).toBeNull();
});

it("refuses mismatched passwords before consuming the recovery link", async () => {
	window.history.replaceState(
		{},
		"",
		`/recover#token=${token}&purpose=password_recovery`,
	);
	recoveryServerFnMocks.inspectPasswordRecoveryFn.mockResolvedValue({
		status: "usable",
	});

	await renderWithRouter(<RecoveryWall />, "/recover");
	await screen.findByRole("heading", { name: "Choose a new password" });
	await userEvent.type(
		screen.getByLabelText("New password"),
		"a-new-password-phrase",
	);
	await userEvent.type(
		screen.getByLabelText("Confirm new password"),
		"another-password",
	);
	await userEvent.click(
		screen.getByRole("button", { name: "Change password" }),
	);

	expect(await screen.findByRole("alert")).toMatchTextContent(
		"The passwords do not match",
	);
	expect(
		recoveryServerFnMocks.completePasswordRecoveryFn,
	).not.toHaveBeenCalled();
});

it("shows the same acknowledgement whatever the account", async () => {
	recoveryServerFnMocks.requestPasswordRecoveryFn.mockResolvedValue({
		status: "accepted",
	});

	await renderWithRouter(<RecoveryWall />, "/recover");
	await userEvent.type(
		await screen.findByLabelText("Username"),
		"nobody-by-this-name",
	);
	await userEvent.click(
		screen.getByRole("button", { name: "Send recovery link" }),
	);

	expect(
		await screen.findByRole("heading", { name: "Check your email" }),
	).toBeInTheDocument();
	expect(
		screen.getByText(
			"If you asked for a link in the last hour, use that link. Virtool does not send a new one.",
		),
	).toBeInTheDocument();
	expect(
		screen.getByText(/ask an administrator for a reset link/),
	).toBeInTheDocument();
});

it("fills in the username carried from the sign-in form", async () => {
	await renderWithRouter(<RecoveryWall />, "/recover", {
		recoveryUsername: "ada",
	});

	expect(await screen.findByLabelText("Username")).toHaveValue("ada");
});

it.each([
	[true, true],
	[false, false],
])(
	"tells the user when recovery cancelled an email verification (%s)",
	async (cancelled, shown) => {
		window.history.replaceState(
			{},
			"",
			`/recover#token=${token}&purpose=password_recovery`,
		);
		recoveryServerFnMocks.inspectPasswordRecoveryFn.mockResolvedValue({
			status: "usable",
		});
		recoveryServerFnMocks.completePasswordRecoveryFn.mockResolvedValue({
			status: "password_changed",
			next: "login",
			emailVerificationCancelled: cancelled,
		});

		await renderWithRouter(<RecoveryWall />, "/recover");
		await screen.findByRole("heading", { name: "Choose a new password" });
		await userEvent.type(
			screen.getByLabelText("New password"),
			"a-new-password-phrase",
		);
		await userEvent.type(
			screen.getByLabelText("Confirm new password"),
			"a-new-password-phrase",
		);
		await userEvent.click(
			screen.getByRole("button", { name: "Change password" }),
		);

		await screen.findByRole("heading", { name: "Password changed" });
		expect(
			screen.queryByText(/cancelled a pending email verification/) !== null,
		).toBe(shown);
	},
);

function outage(): Error {
	return Object.assign(new Error(UNAVAILABLE_MESSAGE), {
		name: CLIENT_ERROR_NAME,
		status: 503,
	});
}

it("keeps a recovery link through an outage", async () => {
	window.history.replaceState(
		{},
		"",
		`/recover#token=${token}&purpose=password_recovery`,
	);
	recoveryServerFnMocks.inspectPasswordRecoveryFn
		.mockRejectedValueOnce(outage())
		.mockResolvedValueOnce({ status: "usable" });

	await renderWithRouter(<RecoveryWall />, "/recover");
	await screen.findByRole("heading", {
		name: "Virtool is temporarily unavailable",
	});
	await userEvent.click(screen.getByRole("button", { name: "Try again" }));

	await screen.findByRole("heading", { name: "Choose a new password" });
	expect(recoveryServerFnMocks.inspectPasswordRecoveryFn).toHaveBeenCalledTimes(
		2,
	);
	expect(
		recoveryServerFnMocks.inspectPasswordRecoveryFn,
	).toHaveBeenNthCalledWith(2, {
		data: { token, purpose: "password_recovery" },
	});
});

it("says an outage interrupted email verification", async () => {
	window.history.replaceState({}, "", `/verify-email?token=${token}`);
	recoveryServerFnMocks.inspectEmailVerificationFn.mockRejectedValueOnce(
		outage(),
	);

	await renderWithRouter(<EmailVerificationWall />, "/verify-email");

	expect(
		await screen.findByRole("heading", {
			name: "Virtool is temporarily unavailable",
		}),
	).toBeInTheDocument();
});

it("keeps an email-change link opened in another account", async () => {
	window.history.replaceState({}, "", `/verify-email?token=${token}`);
	recoveryServerFnMocks.inspectEmailVerificationFn.mockResolvedValue({
		status: "change",
	});
	recoveryServerFnMocks.completeAccountEmailChangeFn.mockResolvedValue({
		status: "wrong_account",
	});
	authServerFnMocks.logoutFn.mockResolvedValue(null);

	await renderWithRouter(<EmailVerificationWall />, "/verify-email");
	await screen.findByRole("heading", { name: "Sign in to change your email" });
	expect(window.sessionStorage.getItem("vt-pending-email-change")).toBe(token);

	await userEvent.click(screen.getByRole("button", { name: "Sign out" }));

	await waitFor(() => expect(reloadPage).toHaveBeenCalledOnce());
	expect(authServerFnMocks.logoutFn).toHaveBeenCalledOnce();
	expect(window.sessionStorage.getItem("vt-pending-email-change")).toBe(token);
});
