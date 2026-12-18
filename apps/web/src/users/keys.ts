import { createQueryKeys } from "@app/queryKeys";

const userKeys = createQueryKeys("users");

/**
 * Query keys for users.
 *
 * `nested()` is the flat list used to populate selectors. It nests under
 * `lists()`, so a single `lists()` invalidation refreshes every list variant.
 *
 * Service accounts are user rows, so their keys nest under the same lists and
 * details, and a change to the `users` domain refreshes them too.
 */
export const userQueryKeys = {
	...userKeys,
	nested: () => [...userKeys.lists(), "nested"] as const,
	serviceAccounts: () => [...userKeys.lists(), "service-accounts"] as const,
	serviceAccount: (userId: number) =>
		[...userKeys.detail(userId), "service-account"] as const,
	serviceAccountApiKeys: (userId: number) =>
		[...userKeys.detail(userId), "api-keys"] as const,
};
