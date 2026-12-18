import { accountQueryKeys, accountSettingsMutationKey } from "@account/keys";
import { recentAuthenticationQueryOptions } from "@account/recentAuthentication";
import {
	confirmTotp,
	enableTotp,
	type TotpEnrollment,
} from "@account/twoFactor";
import { addPasskey, useSingleCeremony } from "@app/passkeys";
import {
	isSessionNotFresh,
	useRecentAuthenticationChallenge,
	useRecentlyAuthenticatedMutation,
} from "@app/recentAuthentication";
import { resetClient } from "@app/utils";
import * as Sentry from "@sentry/tanstackstart-react";
import {
	createApiKeyFn,
	deleteApiKeyFn,
	disableTotpFn,
	findApiKeysFn,
	findPasskeysFn,
	getAccountSecurityFn,
	regenerateRecoveryCodesFn,
	removePasskeyFn,
	renamePasskeyFn,
	updateApiKeyFn,
} from "@server/account/functions";
import { logoutFn } from "@server/auth/functions";
import {
	getEmailDeliveryAvailableFn,
	requestAccountEmailChangeFn,
} from "@server/auth/recoveryFunctions";
import {
	changePasswordFn,
	updateAccountSettingsFn,
	updateAccountUsernameFn,
} from "@server/users/functions";
import {
	createServiceAccountApiKeyFn,
	deleteServiceAccountApiKeyFn,
	findServiceAccountApiKeysFn,
	updateServiceAccountApiKeyFn,
} from "@server/users/serviceAccountFunctions";
import {
	type MutationMeta,
	type QueryClient,
	queryOptions,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { userQueryKeys } from "@users/keys";
import type {
	Account,
	AccountSecurity,
	AccountSettings,
	ApiKey,
	PasskeySummary,
	Permissions,
} from "@virtool/contracts";

/** Query options for whether this instance can send email. */
export function emailDeliveryQueryOptions() {
	return queryOptions({
		queryKey: accountQueryKeys.emailDelivery(),
		queryFn: () => getEmailDeliveryAvailableFn(),
	});
}

/** Query options for the signed-in user's email verification and TOTP state. */
export function accountSecurityQueryOptions() {
	return queryOptions<AccountSecurity>({
		queryKey: accountQueryKeys.security(),
		queryFn: () => getAccountSecurityFn(),
	});
}

/**
 * Initializes a mutator for requesting verification of a new email address.
 *
 * @returns A mutator for queuing an email challenge.
 */
export function useUpdateAccount() {
	const queryClient = useQueryClient();
	const mutationFn = useRecentlyAuthenticatedMutation(
		({ email }: { email: string }) =>
			requestAccountEmailChangeFn({ data: { email } }),
	);

	return useMutation<
		Awaited<ReturnType<typeof requestAccountEmailChangeFn>>,
		Error,
		{ email: string }
	>({
		meta: { errorToast: false },
		mutationFn,
		onSuccess: () => {
			queryClient.invalidateQueries({ queryKey: accountQueryKeys.security() });
		},
	});
}

/**
 * Initializes a mutator for changing the current account's username
 *
 * @returns A mutator for changing the account username
 */
export function useUpdateUsername() {
	const queryClient = useQueryClient();
	const mutationFn = useRecentlyAuthenticatedMutation(
		({ username }: { username: string }) =>
			updateAccountUsernameFn({ data: { username } }),
	);

	return useMutation<
		Awaited<ReturnType<typeof updateAccountUsernameFn>>,
		Error,
		{ username: string }
	>({
		meta: { errorToast: false },
		mutationFn,
		onSuccess: () => {
			queryClient.invalidateQueries({ queryKey: accountQueryKeys.all() });
		},
	});
}

/**
 * Initializes a mutator for changing the current account's settings.
 *
 * The cached account takes the change at once, so a control bound to a setting
 * does not wait on the round trip. A failed change puts the old settings back.
 *
 * Changes run one at a time, so a quick second change cannot reach the server
 * first and be overwritten by the one it replaced.
 *
 * @returns A mutator for changing the account settings
 */
export function useUpdateAccountSettings(meta?: MutationMeta) {
	const queryClient = useQueryClient();

	return useMutation<
		AccountSettings,
		Error,
		Partial<AccountSettings>,
		{ previous: Account | undefined }
	>({
		meta,
		mutationFn: (settings) => updateAccountSettingsFn({ data: settings }),
		mutationKey: accountSettingsMutationKey,
		scope: { id: "account-settings" },
		onMutate: async (settings) => {
			await queryClient.cancelQueries({
				exact: true,
				queryKey: accountQueryKeys.all(),
			});

			const previous = queryClient.getQueryData<Account>(
				accountQueryKeys.all(),
			);

			if (previous) {
				queryClient.setQueryData<Account>(accountQueryKeys.all(), {
					...previous,
					settings: { ...previous.settings, ...settings },
				});
			}

			return { previous };
		},
		onError: (_error, _settings, context) => {
			if (context?.previous) {
				queryClient.setQueryData(accountQueryKeys.all(), context.previous);
			}
		},
		onSettled: () => {
			// A refetch while a queued change waits would show the settings from
			// before that change.
			if (
				queryClient.isMutating({ mutationKey: accountSettingsMutationKey }) > 1
			) {
				return;
			}

			queryClient.invalidateQueries({
				exact: true,
				queryKey: accountQueryKeys.all(),
			});
		},
	});
}

/**
 * Initializes a mutator for changing the current account's password.
 *
 * The change signs out every other browser, so the refresh includes the
 * session list.
 *
 * @returns A mutator for changing the account password
 */
export function useChangePassword() {
	const queryClient = useQueryClient();
	const mutationFn = useRecentlyAuthenticatedMutation(
		({ oldPassword, password }: { oldPassword: string; password: string }) =>
			changePasswordFn({ data: { oldPassword, password } }),
	);

	return useMutation<
		Awaited<ReturnType<typeof changePasswordFn>>,
		Error,
		{ oldPassword: string; password: string }
	>({
		meta: { errorToast: false },
		mutationFn,
		onSuccess: () => {
			queryClient.invalidateQueries({ queryKey: accountQueryKeys.all() });
		},
	});
}

function getApiKeysQueryKey(serviceAccountId?: number) {
	return serviceAccountId === undefined
		? accountQueryKeys.apiKeys()
		: userQueryKeys.serviceAccountApiKeys(serviceAccountId);
}

/**
 * Fetches the API keys for the current user, or for a service account
 *
 * @param serviceAccountId - The service account that holds the keys. Omit for the current user
 * @returns A list of API keys
 */
export function useFetchApiKeys(serviceAccountId?: number) {
	return useQuery<ApiKey[]>({
		queryKey: getApiKeysQueryKey(serviceAccountId),
		queryFn: () =>
			serviceAccountId === undefined
				? findApiKeysFn()
				: findServiceAccountApiKeysFn({ data: { userId: serviceAccountId } }),
	});
}

/**
 * Initializes a mutator for creating a new API key
 *
 * @param serviceAccountId - The service account that gets the key. Omit for the current user
 * @returns A mutator for creating a new API key
 */
export function useCreateApiKey(serviceAccountId?: number) {
	const queryClient = useQueryClient();
	const mutationFn = useRecentlyAuthenticatedMutation(
		({ name, permissions }: { name: string; permissions: Permissions }) =>
			serviceAccountId === undefined
				? createApiKeyFn({ data: { name, permissions } })
				: createServiceAccountApiKeyFn({
						data: { userId: serviceAccountId, name, permissions },
					}),
	);

	return useMutation<
		Awaited<ReturnType<typeof createApiKeyFn>>,
		Error,
		{ name: string; permissions: Permissions }
	>({
		mutationFn,
		onSuccess: () => {
			queryClient.invalidateQueries({
				queryKey: getApiKeysQueryKey(serviceAccountId),
			});
		},
	});
}

/**
 * Initializes a mutator for updating an API key
 *
 * @param serviceAccountId - The service account that holds the key. Omit for the current user
 * @returns A mutator for updating an API key
 */
export function useUpdateApiKey(serviceAccountId?: number) {
	const queryClient = useQueryClient();
	const mutationFn = useRecentlyAuthenticatedMutation(
		({ keyId, permissions }: { keyId: number; permissions: Permissions }) =>
			serviceAccountId === undefined
				? updateApiKeyFn({ data: { keyId, permissions } })
				: updateServiceAccountApiKeyFn({
						data: { userId: serviceAccountId, keyId, permissions },
					}),
	);

	return useMutation<
		Awaited<ReturnType<typeof updateApiKeyFn>>,
		Error,
		{ keyId: number; permissions: Permissions }
	>({
		mutationFn,
		onSuccess: () => {
			queryClient.invalidateQueries({
				queryKey: getApiKeysQueryKey(serviceAccountId),
			});
		},
	});
}

/**
 * Initializes a mutator for deleting an API key
 *
 * @param serviceAccountId - The service account that holds the key. Omit for the current user
 * @returns A mutator for deleting an API key
 */
export function useDeleteApiKey(serviceAccountId?: number) {
	const queryClient = useQueryClient();
	const mutationFn = useRecentlyAuthenticatedMutation(
		({ keyId }: { keyId: number }) =>
			serviceAccountId === undefined
				? deleteApiKeyFn({ data: { keyId } })
				: deleteServiceAccountApiKeyFn({
						data: { userId: serviceAccountId, keyId },
					}),
	);

	return useMutation<null, Error, { keyId: number }>({
		mutationFn,
		onSuccess: () => {
			queryClient.invalidateQueries({
				queryKey: getApiKeysQueryKey(serviceAccountId),
			});
		},
	});
}

/** Query options for the current user's passkeys. */
export function passkeysQueryOptions() {
	return queryOptions({
		queryKey: accountQueryKeys.passkeys(),
		queryFn: () => findPasskeysFn(),
	});
}

// Better Auth checks freshness again when the ceremony is verified, and the
// registration challenge it issues lives for 5 minutes. With this much left,
// the session cannot go stale while the authenticator creates the passkey.
// Registration doesn't retry on its own after a challenge: a retry can lose the
// browser's user activation, and a retry after a rejected verification leaves
// an orphaned passkey on the authenticator.
const PASSKEY_REGISTRATION_FRESHNESS_MS = 5 * 60 * 1000;

/** The result of one request to add a passkey. */
type PasskeyRegistration = "added" | "confirmed";

/**
 * Initializes a mutator that registers a passkey for the current user.
 *
 * A session that is stale, or that could become stale during the ceremony,
 * gets the recent-authentication challenge before the ceremony starts. The
 * mutation then resolves to `"confirmed"` and does not start the ceremony: the
 * user must start it again with a new click. An automatic retry can lose the browser's user activation,
 * and a retry after a rejected verification leaves an orphaned passkey on the
 * authenticator.
 */
export function useRegisterPasskey() {
	const queryClient = useQueryClient();
	const requestChallenge = useRecentAuthenticationChallenge();
	const ceremony = useSingleCeremony<void, void>(addPasskey);

	// The next click reads the cached deadline, so it must already be the one
	// that the challenge set.
	async function confirm(): Promise<PasskeyRegistration> {
		await requestChallenge();
		await queryClient.fetchQuery({
			...recentAuthenticationQueryOptions(),
			staleTime: 0,
		});
		return "confirmed";
	}

	async function register(): Promise<PasskeyRegistration> {
		const { freshUntil } = await queryClient.ensureQueryData(
			recentAuthenticationQueryOptions(),
		);
		if (freshUntil - Date.now() < PASSKEY_REGISTRATION_FRESHNESS_MS) {
			return confirm();
		}
		try {
			await ceremony();
		} catch (error) {
			if (!isSessionNotFresh(error)) {
				throw error;
			}
			return confirm();
		}
		return "added";
	}

	return useMutation<PasskeyRegistration, Error, void>({
		meta: { errorToast: false },
		mutationFn: register,
		onSuccess: (result) => {
			if (result === "added") {
				queryClient.invalidateQueries({
					queryKey: accountQueryKeys.passkeys(),
				});
			}
		},
	});
}

/** Initializes a mutator that renames one of the current user's passkeys. */
export function useRenamePasskey() {
	const queryClient = useQueryClient();
	const mutationFn = useRecentlyAuthenticatedMutation(
		({ managementId, name }: { managementId: number; name: string }) =>
			renamePasskeyFn({ data: { managementId, name } }),
	);

	return useMutation<
		PasskeySummary,
		Error,
		{ managementId: number; name: string }
	>({
		meta: { errorToast: false },
		mutationFn,
		onSettled: () => {
			queryClient.invalidateQueries({ queryKey: accountQueryKeys.passkeys() });
		},
	});
}

/** Initializes a mutator that removes one of the current user's passkeys. */
export function useRemovePasskey() {
	const queryClient = useQueryClient();
	const mutationFn = useRecentlyAuthenticatedMutation(
		({ managementId }: { managementId: number }) =>
			removePasskeyFn({ data: { managementId } }),
	);

	return useMutation<null, Error, { managementId: number }>({
		meta: { errorToast: false },
		mutationFn,
		onSuccess: () => {
			queryClient.invalidateQueries({ queryKey: accountQueryKeys.passkeys() });
		},
	});
}

/**
 * Initializes a mutator that starts TOTP enrollment.
 *
 * The result holds the TOTP secret and the recovery codes, so the cache drops
 * it as soon as no component uses it.
 */
export function useEnableTotp() {
	return useMutation<TotpEnrollment, Error, { password: string }>({
		meta: { errorToast: false },
		gcTime: 0,
		mutationFn: ({ password }) => enableTotp(password),
	});
}

/**
 * Initializes a mutator that confirms TOTP enrollment with a code.
 *
 * Better Auth replaces the current session when TOTP turns on, so the session
 * list refreshes too.
 */
export function useConfirmTotp() {
	const queryClient = useQueryClient();

	return useMutation<void, Error, { code: string }>({
		meta: { errorToast: false },
		gcTime: 0,
		mutationFn: ({ code }) => confirmTotp(code),
		onSuccess: () => invalidateTwoFactorQueries(queryClient),
	});
}

/** Initializes a mutator that replaces every recovery code. */
export function useRegenerateRecoveryCodes() {
	const queryClient = useQueryClient();
	const mutationFn = useRecentlyAuthenticatedMutation(
		({ password }: { password: string }) =>
			regenerateRecoveryCodesFn({ data: { password } }),
	);

	return useMutation<string[], Error, { password: string }>({
		meta: { errorToast: false },
		gcTime: 0,
		mutationFn,
		onSuccess: () => {
			queryClient.invalidateQueries({ queryKey: accountQueryKeys.security() });
		},
	});
}

/**
 * Initializes a mutator that turns TOTP off.
 *
 * Better Auth replaces the current session when TOTP turns off, so the session
 * list refreshes too.
 */
export function useDisableTotp() {
	const queryClient = useQueryClient();
	const mutationFn = useRecentlyAuthenticatedMutation(
		({ password }: { password: string }) =>
			disableTotpFn({ data: { password } }),
	);

	return useMutation<null, Error, { password: string }>({
		meta: { errorToast: false },
		gcTime: 0,
		mutationFn,
		onSuccess: () => invalidateTwoFactorQueries(queryClient),
	});
}

function invalidateTwoFactorQueries(queryClient: QueryClient) {
	return Promise.all([
		queryClient.invalidateQueries({ queryKey: accountQueryKeys.security() }),
		queryClient.invalidateQueries({
			queryKey: accountQueryKeys.activeSessions(),
		}),
	]);
}

/**
 * Initializes a mutator for logging out a user
 *
 * The optional variables are session storage entries kept across the reload.
 *
 * @returns A mutator for logging out a user
 */
export function useLogout() {
	return useMutation<null, Error, Record<string, string> | undefined>({
		mutationFn: () => logoutFn(),
		onSuccess: (_data, keep) => {
			Sentry.setUser(null);
			resetClient(keep);
		},
	});
}
