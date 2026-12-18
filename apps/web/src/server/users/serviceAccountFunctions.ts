import { createServerFn } from "@tanstack/react-start";
import { permissionsSchema, rowIdSchema } from "@virtool/contracts";
import {
	ApiKeyNotFoundError,
	createApiKey,
	deleteApiKey,
	findApiKeys,
	updateApiKey,
} from "@virtool/data/account/data";
import { LastFullAdministratorError } from "@virtool/data/users/administrators";
import {
	GroupMembershipError,
	PendingAccountError,
	ServiceUsernameError,
	UserConflictError,
	UserNotFoundError,
} from "@virtool/data/users/data";
import {
	convertUserToServiceAccount,
	createServiceAccount,
	getServiceAccount,
	listServiceAccounts,
	ServiceAccountConversionForbiddenError,
	updateServiceAccount,
} from "@virtool/data/users/serviceAccounts";
import { z } from "zod";
import { recordAccountLifecycle } from "../accountLifecycleTelemetry";
import { PROTECTED_OPERATIONS } from "../auth/freshness";
import { ForbiddenError } from "../auth/middleware";
import { adminRole, recentlyAuthenticated } from "../auth/policy";
import { checkReservedUsername, checkUsername } from "../auth/username";
import { db } from "../composition";
import { ClientError } from "../errors";
import { assertUserOperationAllowed } from "./operations";

const userIdSchema = z.object({ userId: rowIdSchema });

const createServiceAccountSchema = z.object({
	username: z.string().trim().min(1),
	groups: z.array(rowIdSchema).default([]),
	primaryGroup: rowIdSchema.nullable().default(null),
});

const updateServiceAccountSchema = userIdSchema.extend({
	active: z.boolean().optional(),
	username: z.string().trim().min(1).optional(),
	groups: z.array(rowIdSchema).optional(),
	primaryGroup: rowIdSchema.nullable().optional(),
});

const createKeySchema = userIdSchema.extend({
	name: z.string().trim().min(1),
	permissions: permissionsSchema.partial().default({}),
});

const keySchema = userIdSchema.extend({ keyId: rowIdSchema });

const updateKeySchema = keySchema.extend({
	permissions: permissionsSchema.partial().default({}),
});

function rethrowAsHttp(err: unknown): never {
	if (err instanceof UserNotFoundError) {
		throw new ClientError("Account not found.", 404);
	}
	if (err instanceof UserConflictError) {
		throw new ClientError("Username is already in use.", 409);
	}
	if (err instanceof ServiceUsernameError) {
		throw new ClientError(
			"The username of a service account can't start with “job”.",
			400,
		);
	}
	if (err instanceof GroupMembershipError) {
		throw new ClientError("Account is not a member of group.", 400);
	}
	if (err instanceof PendingAccountError) {
		throw new ClientError("User has not completed account setup.", 409);
	}
	if (err instanceof ServiceAccountConversionForbiddenError) {
		throw new ForbiddenError();
	}
	if (err instanceof LastFullAdministratorError) {
		throw new ClientError("Cannot remove the last full administrator.", 409);
	}
	if (err instanceof ApiKeyNotFoundError) {
		throw new ClientError("API key not found.", 404);
	}
	throw err;
}

/** List every service account, including deactivated ones. */
export const listServiceAccountsFn = createServerFn({ method: "POST" })
	.middleware([adminRole("users")])
	.handler(async () => listServiceAccounts(db));

/** Get one service account. A user who is not a service gives a 404. */
export const getServiceAccountFn = createServerFn({ method: "POST" })
	.middleware([adminRole("users")])
	.validator(userIdSchema)
	.handler(async ({ data }) => {
		try {
			return await getServiceAccount(db, data.userId);
		} catch (err) {
			throw rethrowAsHttp(err);
		}
	});

/** Create a service account with no API key. */
export const createServiceAccountFn = createServerFn({ method: "POST" })
	.middleware([
		adminRole("users"),
		recentlyAuthenticated(PROTECTED_OPERATIONS.serviceAccountCreate),
	])
	.validator(createServiceAccountSchema)
	.handler(async ({ context, data }) => {
		checkUsername(data.username);
		checkReservedUsername(data.username);

		try {
			const account = await createServiceAccount(db, data);
			recordAccountLifecycle({
				operation: "service_account_create",
				outcome: "success",
				message: "service account created",
				userId: account.id,
				issuerUserId: context.principal.userId,
			});
			return account;
		} catch (err) {
			recordAccountLifecycle({
				operation: "service_account_create",
				outcome: "failure",
				message: "service account creation failed",
				issuerUserId: context.principal.userId,
			});
			throw rethrowAsHttp(err);
		}
	});

/** Change a service account's username, groups, or activation. */
export const updateServiceAccountFn = createServerFn({ method: "POST" })
	.middleware([
		adminRole("users"),
		recentlyAuthenticated(PROTECTED_OPERATIONS.userUpdate),
	])
	.validator(updateServiceAccountSchema)
	.handler(async ({ context, data }) => {
		await assertUserOperationAllowed(
			context.principal,
			{ userId: data.userId },
			data.active === false ? "deactivate" : "update",
		);

		const { userId, ...values } = data;
		if (values.username !== undefined) {
			checkUsername(values.username);
			checkReservedUsername(values.username);
		}
		try {
			return await updateServiceAccount(db, userId, values);
		} catch (err) {
			throw rethrowAsHttp(err);
		}
	});

/**
 * Convert a human user to a service account, which nothing can undo.
 *
 * An administrator target needs the `full` role. This refuses the caller's own
 * account.
 */
export const convertUserToServiceAccountFn = createServerFn({ method: "POST" })
	.middleware([
		adminRole("users"),
		recentlyAuthenticated(PROTECTED_OPERATIONS.serviceAccountConvert),
	])
	.validator(userIdSchema)
	.handler(async ({ context, data }) => {
		await assertUserOperationAllowed(
			context.principal,
			{ userId: data.userId },
			"service_account_convert",
		);

		try {
			const account = await convertUserToServiceAccount(
				db,
				data.userId,
				context.principal.userId,
			);
			recordAccountLifecycle({
				operation: "service_account_convert",
				outcome: "success",
				message: "user converted to service account",
				userId: data.userId,
				issuerUserId: context.principal.userId,
			});
			return account;
		} catch (err) {
			recordAccountLifecycle({
				operation: "service_account_convert",
				outcome: "failure",
				message: "conversion to service account failed",
				userId: data.userId,
				issuerUserId: context.principal.userId,
			});
			throw rethrowAsHttp(err);
		}
	});

// Each API key handler reads the service account first. Without that check, an
// administrator could manage the keys of any human user.

/** List the API keys of a service account. */
export const findServiceAccountApiKeysFn = createServerFn({ method: "POST" })
	.middleware([adminRole("users")])
	.validator(userIdSchema)
	.handler(async ({ data }) => {
		try {
			await getServiceAccount(db, data.userId);
			return await findApiKeys(db, data.userId);
		} catch (err) {
			throw rethrowAsHttp(err);
		}
	});

/** Create an API key for a service account and return its secret once. */
export const createServiceAccountApiKeyFn = createServerFn({ method: "POST" })
	.middleware([
		adminRole("users"),
		recentlyAuthenticated(PROTECTED_OPERATIONS.apiKeyCreate),
	])
	.validator(createKeySchema)
	.handler(async ({ context, data }) => {
		const { userId, ...values } = data;
		await assertUserOperationAllowed(context.principal, { userId }, "update");

		try {
			await getServiceAccount(db, userId);
			const { key, apiKey } = await createApiKey(db, userId, values);
			return { ...apiKey, key };
		} catch (err) {
			throw rethrowAsHttp(err);
		}
	});

/** Change the permissions of a service account's API key. */
export const updateServiceAccountApiKeyFn = createServerFn({ method: "POST" })
	.middleware([
		adminRole("users"),
		recentlyAuthenticated(PROTECTED_OPERATIONS.apiKeyPermissionsUpdate),
	])
	.validator(updateKeySchema)
	.handler(async ({ context, data }) => {
		const { keyId, permissions, userId } = data;
		await assertUserOperationAllowed(context.principal, { userId }, "update");

		try {
			await getServiceAccount(db, userId);
			return await updateApiKey(db, userId, keyId, permissions);
		} catch (err) {
			throw rethrowAsHttp(err);
		}
	});

/** Delete a service account's API key. */
export const deleteServiceAccountApiKeyFn = createServerFn({ method: "POST" })
	.middleware([
		adminRole("users"),
		recentlyAuthenticated(PROTECTED_OPERATIONS.apiKeyDelete),
	])
	.validator(keySchema)
	.handler(async ({ context, data }) => {
		const { keyId, userId } = data;
		await assertUserOperationAllowed(context.principal, { userId }, "update");

		try {
			await getServiceAccount(db, userId);
			await deleteApiKey(db, userId, keyId);
			return null;
		} catch (err) {
			throw rethrowAsHttp(err);
		}
	});
