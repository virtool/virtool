import { invalidateChange } from "@app/invalidate";
import { useRecentlyAuthenticatedMutation } from "@app/recentAuthentication";
import {
	createUserFn,
	deletePendingUserFn,
	findUsersFn,
	getInvitationEmailAvailabilityFn,
	getInvitationFn,
	getUserFn,
	listUsersFn,
	regenerateInvitationFn,
	resetUserTotpFn,
	revokeUserAccessFn,
	searchUsersFn,
	setAdministratorRoleFn,
	updateUserFn,
} from "@server/users/functions";
import { updateServiceAccountFn } from "@server/users/serviceAccountFunctions";
import {
	keepPreviousData,
	type MutationMeta,
	queryOptions,
	useInfiniteQuery,
	useMutation,
	useQuery,
	useQueryClient,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { userQueryKeys } from "@users/keys";
import type {
	AdministratorRoleName,
	SortDirection,
	UserNested,
	UserRoleFilter,
	UserSortField,
	UserStatus,
} from "@virtool/contracts";

/** Query whether invitation emails can currently be sent. */
export function useInvitationEmailAvailability() {
	return useQuery({
		queryKey: [...userQueryKeys.all(), "invitation-email-availability"],
		queryFn: () => getInvitationEmailAvailabilityFn(),
	});
}

/**
 * Fetch every active user, for populating selectors and filters
 *
 * @returns A list of users with their ids and usernames
 */
export function useListUsers() {
	return useQuery<UserNested[]>({
		queryKey: userQueryKeys.nested(),
		queryFn: () => listUsersFn(),
	});
}

/**
 * Setup query for fetching user search results for infinite scrolling view
 *
 * @param perPage - The number of users to fetch per page
 * @param term - The search term to filter users by
 * @returns An UseInfiniteQueryResult object containing the user search results
 */
export function useInfiniteFindUsers(
	perPage: number,
	term: string,
	excludeIds: readonly number[],
) {
	return useInfiniteQuery({
		queryKey: userQueryKeys.infiniteList([perPage, term, excludeIds]),
		queryFn: ({ pageParam }) =>
			searchUsersFn({
				data: {
					page: pageParam as number,
					perPage,
					term,
					excludeIds: [...excludeIds],
				},
			}),
		initialPageParam: 1,
		getNextPageParam: (lastPage) => {
			if (lastPage.page >= lastPage.pageCount) {
				return undefined;
			}
			return (lastPage.page || 1) + 1;
		},
		placeholderData: keepPreviousData,
	});
}

/** The filters, ordering, and page of the user administration list. */
export type AdministeredUsersQuery = {
	direction: SortDirection;
	page: number;
	perPage: number;
	roles: UserRoleFilter[];
	sort: UserSortField;
	statuses: UserStatus[];
	term: string;
};

/** Query options for a page of the user administration list. */
export function usersQueryOptions(query: AdministeredUsersQuery) {
	return queryOptions({
		queryKey: userQueryKeys.list([
			query.page,
			query.perPage,
			query.term,
			query.statuses,
			query.roles,
			query.sort,
			query.direction,
		]),
		queryFn: () => findUsersFn({ data: query }),
	});
}

/**
 * Fetch a page of the user administration list, suspending until it resolves.
 *
 * `data` is always defined, and a failed request throws to the nearest route
 * error boundary instead of resolving to `undefined`. Use this from components
 * rendered under the user administration route, whose loader prefetches the
 * page — loading and errors are handled by the route's Suspense and
 * `errorComponent` rather than inline.
 */
export function useSuspenseUsers(query: AdministeredUsersQuery) {
	return useSuspenseQuery(usersQueryOptions(query));
}

/**
 * Initializes a mutator for creating a user
 *
 * @returns A mutator for creating a user
 */
export function useCreateUser() {
	const queryClient = useQueryClient();
	const mutationFn = useRecentlyAuthenticatedMutation(
		(data: {
			email: string;
			deliveryIntent: "copy_only" | "email";
			administratorRole: AdministratorRoleName | null;
			groups: number[];
			primaryGroup?: number | null;
		}) => createUserFn({ data }),
	);
	return useMutation<
		Awaited<ReturnType<typeof createUserFn>>,
		Error,
		{
			email: string;
			deliveryIntent: "copy_only" | "email";
			administratorRole: AdministratorRoleName | null;
			groups: number[];
			primaryGroup?: number | null;
		}
	>({
		meta: { errorToast: false },
		mutationFn,
		onSuccess: (result) => {
			invalidateChange(queryClient, {
				domain: "users",
				operation: "insert",
				id: result.user.id,
			});
		},
	});
}

/** Query options for the safe invitation metadata attached to a pending user. */
export function invitationQueryOptions(userId: number) {
	return queryOptions({
		queryKey: [...userQueryKeys.detail(userId), "invitation"],
		queryFn: () => getInvitationFn({ data: { userId } }),
	});
}

/** Issue a fresh invitation generation and expose its token only to the caller. */
export function useRegenerateInvitation() {
	const queryClient = useQueryClient();
	const mutationFn = useRecentlyAuthenticatedMutation(
		({
			userId,
			deliveryIntent,
		}: {
			userId: number;
			deliveryIntent: "copy_only" | "email";
		}) => regenerateInvitationFn({ data: { userId, deliveryIntent } }),
	);
	return useMutation({
		meta: { errorToast: false },
		mutationFn,
		onSuccess: (result) => {
			queryClient.setQueryData(
				[...userQueryKeys.detail(result.user.id), "invitation"],
				result.invitation,
			);
		},
	});
}

/** Delete a user whose invitation is still pending. */
export function useDeletePendingUser() {
	const queryClient = useQueryClient();
	const mutationFn = useRecentlyAuthenticatedMutation((userId: number) =>
		deletePendingUserFn({ data: { userId } }),
	);
	return useMutation({
		meta: { errorToast: false },
		mutationFn,
		onSuccess: (_data, userId) => {
			invalidateChange(queryClient, {
				domain: "users",
				operation: "delete",
				id: userId,
			});
		},
	});
}

/**
 * Query options for a single user.
 *
 * @param userId - The id of the user to fetch
 */
export function userQueryOptions(userId: number) {
	return queryOptions({
		queryKey: userQueryKeys.detail(userId),
		queryFn: () => getUserFn({ data: { userId } }),
	});
}

/**
 * Fetches a single user, suspending until it resolves.
 *
 * `data` is always defined, and a failed request throws to the nearest route
 * error boundary. Use this from components rendered under a route whose loader
 * prefetches the user.
 *
 * @param userId - The id of the user to fetch
 */
export function useSuspenseUser(userId: number) {
	return useSuspenseQuery(userQueryOptions(userId));
}

/** Values accepted when updating a user from the administration views. */
export type UserUpdate = {
	active?: boolean;
	username?: string;
	groups?: number[];
	primaryGroup?: number | null;
};

type UseUpdateUserOptions = {
	/** The kind of account to update */
	kind?: "human" | "service";
	meta?: MutationMeta;
};

/**
 * Initializes a mutator for updating a user or a service account.
 *
 * @returns A mutator for updating a user
 */
export function useUpdateUser({
	kind = "human",
	meta,
}: UseUpdateUserOptions = {}) {
	const queryClient = useQueryClient();
	const mutationFn = useRecentlyAuthenticatedMutation(
		async ({ userId, update }: { userId: number; update: UserUpdate }) => {
			const data = { userId, ...update };
			await (kind === "service"
				? updateServiceAccountFn({ data })
				: updateUserFn({ data }));
		},
	);
	return useMutation<void, Error, { userId: number; update: UserUpdate }>({
		meta,
		mutationFn,
		onSuccess: (_data, { userId }) => {
			invalidateChange(queryClient, {
				domain: "users",
				operation: "update",
				id: userId,
			});
		},
	});
}

/**
 * Set up a query for updating users administrator roles
 *
 * @returns A mutator for updating a users administrator role
 */
export function useSetAdministratorRole() {
	const queryClient = useQueryClient();
	const mutationFn = useRecentlyAuthenticatedMutation(
		({
			role,
			user_id,
		}: {
			role: AdministratorRoleName | null;
			user_id: number;
		}) => setAdministratorRoleFn({ data: { userId: user_id, role } }),
	);
	return useMutation<
		Awaited<ReturnType<typeof setAdministratorRoleFn>>,
		Error,
		{ role: AdministratorRoleName | null; user_id: number }
	>({
		mutationFn,
		onSuccess: (_data, { user_id }) => {
			invalidateChange(queryClient, {
				domain: "users",
				operation: "update",
				id: user_id,
			});
		},
	});
}

/** Remove every credential and session a user holds. */
export function useRevokeUserAccess() {
	const queryClient = useQueryClient();
	const mutationFn = useRecentlyAuthenticatedMutation((userId: number) =>
		revokeUserAccessFn({ data: { userId } }),
	);
	return useMutation({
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

/** Remove a user's TOTP enrollment and end their sessions. */
export function useResetUserTotp() {
	const queryClient = useQueryClient();
	const mutationFn = useRecentlyAuthenticatedMutation((userId: number) =>
		resetUserTotpFn({ data: { userId } }),
	);
	return useMutation({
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
