import type { ApiKey, ServiceAccount } from "@virtool/contracts";
import { type Mock, vi } from "vitest";

/**
 * Mock handles for the `@server/users/serviceAccountFunctions` server-fn
 * module. Wired in globally from `tests/serverFnMocks.ts`.
 */
export const serviceAccountServerFnMocks = {
	convertUserToServiceAccountFn: vi.fn(),
	createServiceAccountApiKeyFn: vi.fn(),
	createServiceAccountFn: vi.fn(),
	deleteServiceAccountApiKeyFn: vi.fn(),
	findServiceAccountApiKeysFn: vi.fn(),
	getServiceAccountFn: vi.fn(),
	listServiceAccountsFn: vi.fn(),
	updateServiceAccountApiKeyFn: vi.fn(),
	updateServiceAccountFn: vi.fn(),
};

/** Sets up listServiceAccounts to resolve with the given accounts. */
export function mockListServiceAccounts(accounts: ServiceAccount[]): Mock {
	serviceAccountServerFnMocks.listServiceAccountsFn.mockResolvedValue(accounts);
	return serviceAccountServerFnMocks.listServiceAccountsFn;
}

/** Sets up getServiceAccount and its API keys to resolve. */
export function mockGetServiceAccount(
	account: ServiceAccount,
	apiKeys: ApiKey[] = [],
): Mock {
	serviceAccountServerFnMocks.getServiceAccountFn.mockResolvedValue(account);
	serviceAccountServerFnMocks.findServiceAccountApiKeysFn.mockResolvedValue(
		apiKeys,
	);
	return serviceAccountServerFnMocks.getServiceAccountFn;
}
