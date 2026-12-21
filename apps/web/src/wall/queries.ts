import { accountQueryKeys } from "@account/keys";
import { signInWithPasskey, useSingleCeremony } from "@app/passkeys";
import {
	cancelEmailRemediationFn,
	changeEmailRemediationFn,
	completeEmailRemediationFn,
	createFirstUserFn,
	getEmailRemediationFn,
	loginFn,
	promoteEmailRemediationFn,
	resendEmailRemediationFn,
	submitEmailRemediationFn,
	verifyTwoFactorFn,
} from "@server/auth/functions";
import { changeRequiredPasswordFn } from "@server/users/functions";
import {
	queryOptions,
	useMutation,
	useQueryClient,
} from "@tanstack/react-query";
import { rootQueryKeys } from "@wall/keys";

/** Result of a login attempt. */
export type LoginResult = Awaited<ReturnType<typeof loginFn>>;

/** Query options for resumable restricted email-remediation state. */
export function emailRemediationQueryOptions() {
	return queryOptions({
		queryKey: ["email-remediation"],
		queryFn: () => getEmailRemediationFn(),
		refetchInterval: (query) =>
			query.state.data?.status === "pending" ? 3_000 : false,
	});
}

/**
 * Initializes a mutator for creating the first instance user.
 *
 * The new user is authenticated by the server function, so on success the
 * cached root and account documents are dropped. That forces the authenticated
 * route guard to refetch them instead of reusing the pre-setup snapshot, which
 * would otherwise redirect straight back to `/setup`.
 *
 * @returns A mutator for creating the first instance user.
 */
export function useCreateFirstUser() {
	const queryClient = useQueryClient();

	return useMutation<
		Awaited<ReturnType<typeof createFirstUserFn>>,
		Error,
		{ username: string; email: string; password: string }
	>({
		meta: { errorToast: false },
		mutationFn: ({ username, email, password }) =>
			createFirstUserFn({ data: { username, email, password } }),
		onSuccess: () => {
			queryClient.removeQueries({ queryKey: rootQueryKeys.all() });
			queryClient.removeQueries({ queryKey: accountQueryKeys.all() });
		},
	});
}

/**
 * Initializes a mutator for sending a login request to the API.
 *
 * The caller resolves the next step, which drops the previous principal's
 * caches.
 */
export function useLoginMutation() {
	return useMutation<
		LoginResult,
		Error,
		{ username: string; password: string }
	>({
		meta: { errorToast: false },
		mutationFn: ({ username, password }) =>
			loginFn({ data: { username, password } }),
	});
}

/**
 * Initializes a mutator that signs in with a passkey.
 *
 * A passkey verifies the user, so a TOTP-enrolled user does not get the
 * second-factor step. The variable ends the autofill request first and
 * resolves `true` if it signed the user in, which skips the ceremony.
 */
export function usePasskeySignInMutation() {
	const ceremony = useSingleCeremony(signInWithPasskey);

	return useMutation<void, Error, () => Promise<boolean>>({
		meta: { errorToast: false },
		mutationFn: async (stopAutofill) => {
			if (!(await stopAutofill())) {
				await ceremony(undefined);
			}
		},
	});
}

/** Verify a second factor to finish signing in. */
export function useVerifyTwoFactorMutation() {
	return useMutation({
		meta: { errorToast: false },
		mutationFn: (data: { code: string; recovery: boolean }) =>
			verifyTwoFactorFn({ data }),
	});
}

/** Replace a password that breaks the password policy. */
export function useChangeRequiredPassword() {
	return useMutation({
		meta: { errorToast: false },
		mutationFn: (data: { oldPassword: string; password: string }) =>
			changeRequiredPasswordFn({ data }),
	});
}

/** Submit an address for online verification or offline completion. */
export function useSubmitEmailRemediation() {
	return useMutation({
		meta: { errorToast: false },
		mutationFn: ({ email, redirect }: { email: string; redirect?: string }) =>
			submitEmailRemediationFn({ data: { email, redirect } }),
	});
}

/** Send a replacement challenge for the currently staged address. */
export function useResendEmailRemediation() {
	return useMutation({
		meta: { errorToast: false },
		mutationFn: ({ redirect }: { redirect?: string }) =>
			resendEmailRemediationFn({ data: { redirect } }),
	});
}

/** Revoke the staged challenge and return to address entry. */
export function useChangeEmailRemediation() {
	return useMutation({ mutationFn: () => changeEmailRemediationFn() });
}

/** Promote a matching restricted browser after cross-browser verification. */
export function usePromoteEmailRemediation() {
	return useMutation({ mutationFn: () => promoteEmailRemediationFn() });
}

/** Complete remediation with the one-time mailbox token. */
export function completeEmailRemediation(token: string) {
	return completeEmailRemediationFn({ data: { token } });
}

/** Abandon the restricted flow and clear every browser credential. */
export function useCancelEmailRemediation() {
	return useMutation({ mutationFn: () => cancelEmailRemediationFn() });
}
