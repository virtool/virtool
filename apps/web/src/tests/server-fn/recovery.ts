import { type Mock, vi } from "vitest";

/** Mock handles for the recovery and email-verification server functions. */
export const recoveryServerFnMocks = {
	getEmailDeliveryAvailableFn: vi.fn(),
	requestAccountEmailChangeFn: vi.fn(),
	inspectEmailVerificationFn: vi.fn(),
	verifyCurrentEmailFn: vi.fn(),
	completeAccountEmailChangeFn: vi.fn(),
	requestPasswordRecoveryFn: vi.fn(),
	inspectPasswordRecoveryFn: vi.fn(),
	completePasswordRecoveryFn: vi.fn(),
	issueAdministratorRecoveryFn: vi.fn(),
	revokeAdministratorRecoveryFn: vi.fn(),
};

/** Resolve an account-email request with a queued challenge. */
export function mockRequestAccountEmailChange(): Mock {
	recoveryServerFnMocks.requestAccountEmailChangeFn.mockResolvedValue({
		status: "queued",
		expiresAt: new Date(Date.now() + 60_000),
		resendAt: new Date(Date.now() + 30_000),
	});
	return recoveryServerFnMocks.requestAccountEmailChangeFn;
}

/** Resolve the email delivery check with the given availability. */
export function mockGetEmailDeliveryAvailable(available: boolean): Mock {
	recoveryServerFnMocks.getEmailDeliveryAvailableFn.mockResolvedValue({
		available,
	});
	return recoveryServerFnMocks.getEmailDeliveryAvailableFn;
}

/** Resolve an administrator recovery request as emailed or as a copy-only link. */
export function mockIssueAdministratorRecovery(
	delivery: "queued" | "copy_only",
): Mock {
	const expiresAt = new Date(Date.now() + 60 * 60_000);
	recoveryServerFnMocks.issueAdministratorRecoveryFn.mockResolvedValue(
		delivery === "queued"
			? { delivery, expiresAt }
			: {
					delivery,
					expiresAt,
					url: "https://virtool.test/recover#token=secret&purpose=administrator_recovery",
				},
	);
	return recoveryServerFnMocks.issueAdministratorRecoveryFn;
}
