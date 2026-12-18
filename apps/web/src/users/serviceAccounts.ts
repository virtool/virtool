import { invalidateChange } from "@app/invalidate";
import { useRecentlyAuthenticatedMutation } from "@app/recentAuthentication";
import {
	convertUserToServiceAccountFn,
	createServiceAccountFn,
	getServiceAccountFn,
	listServiceAccountsFn,
} from "@server/users/serviceAccountFunctions";
import {
	queryOptions,
	useMutation,
	useQueryClient,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { userQueryKeys } from "@users/keys";
import type { ServiceAccount } from "@virtool/contracts";

/** Query options for every service account. */
export function serviceAccountsQueryOptions() {
	return queryOptions({
		queryKey: userQueryKeys.serviceAccounts(),
		queryFn: () => listServiceAccountsFn(),
	});
}

/** Fetch every service account, suspending until it resolves. */
export function useSuspenseServiceAccounts() {
	return useSuspenseQuery(serviceAccountsQueryOptions());
}

/** Query options for a single service account. */
export function serviceAccountQueryOptions(userId: number) {
	return queryOptions({
		queryKey: userQueryKeys.serviceAccount(userId),
		queryFn: () => getServiceAccountFn({ data: { userId } }),
	});
}

/** Fetch a single service account, suspending until it resolves. */
export function useSuspenseServiceAccount(userId: number) {
	return useSuspenseQuery(serviceAccountQueryOptions(userId));
}

/** Values collected when an administrator creates a service account. */
export type ServiceAccountCreation = {
	username: string;
	groups: number[];
	primaryGroup: number | null;
};

/** Initializes a mutator for creating a service account. */
export function useCreateServiceAccount() {
	const queryClient = useQueryClient();
	const mutationFn = useRecentlyAuthenticatedMutation(
		(data: ServiceAccountCreation) => createServiceAccountFn({ data }),
	);
	return useMutation<ServiceAccount, Error, ServiceAccountCreation>({
		meta: { errorToast: false },
		mutationFn,
		onSuccess: ({ id }) => {
			invalidateChange(queryClient, {
				domain: "users",
				operation: "insert",
				id,
			});
		},
	});
}

/** Initializes a mutator that converts a human user to a service account. */
export function useConvertToServiceAccount() {
	const queryClient = useQueryClient();
	const mutationFn = useRecentlyAuthenticatedMutation((userId: number) =>
		convertUserToServiceAccountFn({ data: { userId } }),
	);
	return useMutation<ServiceAccount, Error, number>({
		meta: { errorToast: false },
		mutationFn,
		onSuccess: (_data, userId) => {
			invalidateChange(queryClient, {
				domain: "users",
				operation: "update",
				id: userId,
			});
		},
	});
}
