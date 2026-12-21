import { accountQueryKeys } from "@account/keys";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createFakeAccount } from "@tests/fake/account";
import { authServerFnMocks } from "@tests/server-fn/auth";
import { recentAuthenticationServerFnMocks } from "@tests/server-fn/recentAuthentication";
import { mockGetRoot } from "@tests/server-fn/root";
import {
	mockGetAccount,
	mockGetAccountMfaEnrollmentRequired,
	mockGetAccountUnauthorized,
} from "@tests/server-fn/users";
import { renderRoute } from "@tests/setup";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { addPasskey, twoFactor, resetClient } = vi.hoisted(() => ({
	addPasskey: vi.fn(),
	twoFactor: {
		enable: vi.fn(),
		verifyTotp: vi.fn(),
	},
	resetClient: vi.fn(),
}));

vi.mock("@app/authClient", () => ({
	authClient: { passkey: { addPasskey }, twoFactor },
}));

vi.mock("@simplewebauthn/browser", () => ({
	WebAuthnAbortService: { cancelCeremony: vi.fn() },
}));

vi.mock("@app/utils", async (importOriginal) => ({
	...(await importOriginal<typeof import("@app/utils")>()),
	resetClient,
}));

const TOTP_URI =
	"otpauth://totp/Virtool:alice?secret=JBSWY3DPEHPK3PXP&issuer=Virtool";
const BACKUP_CODES = ["aaaa-1111", "bbbb-2222"];

function renderEnrollment(path = "/mfa-enrollment?redirect=%2Fsamples") {
	mockGetAccountMfaEnrollmentRequired();
	return renderRoute(path, {
		seed: (queryClient) => {
			queryClient.removeQueries({ queryKey: accountQueryKeys.all() });
		},
	});
}

function stubPasskeySupport(available: boolean) {
	vi.stubGlobal("isSecureContext", available);
	vi.stubGlobal(
		"PublicKeyCredential",
		available ? function PublicKeyCredential() {} : undefined,
	);
}

async function chooseAuthenticatorApp() {
	await userEvent.click(
		await screen.findByRole("button", { name: "Use an authenticator app" }),
	);
}

async function clickAddPasskey() {
	const button = await screen.findByRole("button", { name: "Add a passkey" });
	await waitFor(() => expect(button).toBeEnabled());
	await userEvent.click(button);
}

describe("<MfaEnrollment />", () => {
	beforeEach(() => {
		addPasskey.mockReset();
		stubPasskeySupport(true);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("adds a passkey and continues to the requested page", async () => {
		const { router } = await renderEnrollment();
		addPasskey.mockImplementation(async () => {
			mockGetAccount(createFakeAccount());
			return { data: {}, error: null };
		});

		await clickAddPasskey();

		await waitFor(() =>
			expect(router.state.location.pathname).toBe("/samples"),
		);
		expect(addPasskey).toHaveBeenCalledOnce();
	});

	it("lets the user continue again when Virtool cannot be reached after the passkey is added", async () => {
		const { router } = await renderEnrollment();
		addPasskey.mockImplementation(async () => {
			mockGetAccount(createFakeAccount()).mockRejectedValue(
				Object.assign(new Error("unavailable"), { status: 503 }),
			);
			return { data: {}, error: null };
		});

		await clickAddPasskey();

		expect(await screen.findByRole("alert")).toMatchTextContent(
			"Virtool could not be reached. Try again.",
		);
		mockGetAccount(createFakeAccount());
		await userEvent.click(screen.getByRole("button", { name: "Continue" }));

		await waitFor(() =>
			expect(router.state.location.pathname).toBe("/samples"),
		);
		expect(addPasskey).toHaveBeenCalledOnce();
	});

	it("keeps both choices when the passkey is not added", async () => {
		addPasskey.mockResolvedValue({
			data: null,
			error: { code: "ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY", status: 400 },
		});
		await renderEnrollment();

		await clickAddPasskey();

		expect(
			await screen.findByText("The passkey was not added. Try again."),
		).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Add a passkey" })).toBeEnabled();
		expect(
			screen.getByRole("button", { name: "Use an authenticator app" }),
		).toBeEnabled();
	});

	it("confirms the user's identity first when the session is stale", async () => {
		recentAuthenticationServerFnMocks.getRecentAuthenticationRemainingFn
			.mockResolvedValueOnce(0)
			.mockResolvedValue(15 * 60 * 1000);
		recentAuthenticationServerFnMocks.getRecentAuthenticationMethodsFn.mockResolvedValue(
			{ passkey: false, password: true, totp: false },
		);
		recentAuthenticationServerFnMocks.challengeRecentAuthenticationFn.mockResolvedValue(
			null,
		);
		await renderEnrollment();

		await clickAddPasskey();
		const challenge = await screen.findByRole("dialog", {
			name: "Confirm your identity",
		});
		await userEvent.type(
			await within(challenge).findByLabelText("Password"),
			"hunter2hunter2",
		);
		await userEvent.click(
			within(challenge).getByRole("button", { name: "Continue" }),
		);

		expect(
			await screen.findByText(
				"Your identity is confirmed. Select Add a passkey again to continue.",
			),
		).toBeInTheDocument();
		expect(addPasskey).not.toHaveBeenCalled();

		addPasskey.mockResolvedValue({ data: {}, error: null });
		await clickAddPasskey();
		await waitFor(() => expect(addPasskey).toHaveBeenCalledOnce());
	});

	it("offers only the authenticator app when the browser cannot use passkeys", async () => {
		stubPasskeySupport(false);

		await renderEnrollment();

		expect(await screen.findByLabelText("Password")).toBeInTheDocument();
		expect(
			screen.getByText(/This Virtool instance requires two-factor/),
		).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: /passkey/ })).toBeNull();
		expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
		expect(screen.getByRole("button", { name: "Sign out" })).toBeEnabled();
	});

	it("lets the user return from the password step to the choices", async () => {
		await renderEnrollment();

		await chooseAuthenticatorApp();
		expect(
			await screen.findByRole("heading", {
				name: "Set up an authenticator app",
			}),
		).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Sign out" })).toBeNull();
		await userEvent.click(screen.getByRole("button", { name: "Back" }));

		expect(
			await screen.findByRole("button", { name: "Use an authenticator app" }),
		).toBeInTheDocument();
	});

	it("enrolls, shows the recovery codes once, and follows the server", async () => {
		const user = userEvent.setup();
		twoFactor.enable.mockResolvedValue({
			data: { method: "totp", backupCodes: BACKUP_CODES, totpURI: TOTP_URI },
			error: null,
		});
		twoFactor.verifyTotp.mockResolvedValue({ data: {}, error: null });

		const { router } = await renderEnrollment();

		expect(
			await screen.findByRole("heading", {
				name: "Set up two-factor authentication",
			}),
		).toBeInTheDocument();
		await chooseAuthenticatorApp();
		await user.type(screen.getByLabelText("Password"), "hunter2hunter2");
		await user.click(screen.getByRole("button", { name: "Continue" }));

		expect(
			await screen.findByRole("img", {
				name: "QR code for your authenticator app",
			}),
		).toBeInTheDocument();
		expect(screen.getByDisplayValue("JBSWY3DPEHPK3PXP")).toBeInTheDocument();
		expect(screen.queryByText("aaaa-1111")).toBeNull();
		expect(screen.getByLabelText("Code")).toHaveFocus();

		await user.type(screen.getByLabelText("Code"), "123456");
		await user.click(screen.getByRole("button", { name: "Turn on" }));

		expect(await screen.findByText("aaaa-1111")).toBeInTheDocument();
		expect(twoFactor.verifyTotp).toHaveBeenCalledWith({ code: "123456" });
		const done = screen.getByRole("button", { name: "Done" });
		expect(done).toBeDisabled();
		expect(screen.queryByRole("button", { name: "Sign out" })).toBeNull();

		mockGetAccount(createFakeAccount());
		await user.click(screen.getByText("I have saved these codes"));
		await user.click(done);

		await waitFor(() =>
			expect(router.state.location.pathname).toBe("/samples"),
		);
	});

	it("keeps the user on the password step when the password is wrong", async () => {
		twoFactor.enable.mockResolvedValue({
			data: null,
			error: { code: "INVALID_PASSWORD", status: 400 },
		});

		await renderEnrollment();
		await chooseAuthenticatorApp();

		await userEvent.type(
			await screen.findByLabelText("Password"),
			"wrong-password",
		);
		await userEvent.click(screen.getByRole("button", { name: "Continue" }));

		expect(
			await screen.findByText("The password is not correct."),
		).toBeInTheDocument();
		expect(
			screen.queryByRole("img", {
				name: "QR code for your authenticator app",
			}),
		).toBeNull();
	});

	it("signs the user out", async () => {
		authServerFnMocks.logoutFn.mockResolvedValue(null);

		await renderEnrollment();

		await userEvent.click(
			await screen.findByRole("button", { name: "Sign out" }),
		);

		await waitFor(() => expect(resetClient).toHaveBeenCalled());
		expect(authServerFnMocks.logoutFn).toHaveBeenCalledOnce();
	});

	it("sends a signed-out visitor to sign in", async () => {
		mockGetRoot({ firstUser: false });
		mockGetAccountUnauthorized();

		const { router } = await renderRoute(
			"/mfa-enrollment?redirect=%2Fsamples",
			{
				seed: (queryClient) => {
					queryClient.removeQueries({ queryKey: accountQueryKeys.all() });
				},
			},
		);

		await waitFor(() => expect(router.state.location.pathname).toBe("/login"));
		expect(router.state.location.search).toEqual({ redirect: "/samples" });
	});
});
