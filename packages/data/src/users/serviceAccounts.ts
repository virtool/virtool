import {
	getUserOperationRefusal,
	normalizeUsername,
	type ServiceAccount,
	type User,
} from "@virtool/contracts";
import { and, asc, eq } from "drizzle-orm";
import { deleteUserCredentials } from "../auth/lifecycle";
import { lockUserSetupCredentials } from "../auth/setup";
import { isUniqueViolation } from "../db/errors";
import type { Db } from "../db/pg";
import { takeFirstOrThrow } from "../db/rows";
import { authAccounts } from "../db/schema/auth";
import { users } from "../db/schema/users";
import { AppError } from "../errors";
import { emit } from "../events/emit";
import { assertFullAdministratorRemains } from "./administrators";
import {
	assembleUsers,
	assertServiceUsername,
	insertGroupMemberships,
	isSetUpUser,
	PendingAccountError,
	UserConflictError,
	UserNotFoundError,
	type UserUpdateValues,
	updatePrincipal,
} from "./data";
import { humanPrincipalFilter } from "./principals";

/** Thrown when an issuer can't convert the user to a service account. */
export class ServiceAccountConversionForbiddenError extends AppError {}

/** Values accepted when creating a service account. */
export type CreateServiceAccountValues = {
	username: string;
	groups?: number[];
	primaryGroup?: number | null;
};

function toServiceAccounts(assembled: User[]): ServiceAccount[] {
	return assembled
		.filter(isSetUpUser)
		.map(({ active, groups, id, permissions, primaryGroup, username }) => ({
			active,
			groups,
			id,
			permissions,
			primaryGroup,
			username,
		}));
}

/** List every service account by username, including deactivated ones. */
export async function listServiceAccounts(db: Db): Promise<ServiceAccount[]> {
	const rows = await db
		.select()
		.from(users)
		.where(eq(users.kind, "service"))
		.orderBy(asc(users.username));

	return toServiceAccounts(await assembleUsers(db, rows));
}

/**
 * Get a service account. Throws {@link UserNotFoundError} for a principal of
 * any other kind.
 */
export async function getServiceAccount(
	db: Db,
	userId: number,
): Promise<ServiceAccount> {
	const rows = await db
		.select()
		.from(users)
		.where(and(eq(users.id, userId), eq(users.kind, "service")))
		.limit(1);

	const [account] = toServiceAccounts(await assembleUsers(db, rows));

	if (!account) {
		throw new UserNotFoundError();
	}

	return account;
}

/**
 * Create a service account with no credential. It can't authenticate until it
 * gets an API key.
 *
 * Throws {@link UserConflictError} for a username in use, and
 * `ServiceUsernameError` for one that API key authentication refuses.
 */
export async function createServiceAccount(
	db: Db,
	values: CreateServiceAccountValues,
): Promise<ServiceAccount> {
	assertServiceUsername(values.username);

	const userId = await db
		.transaction(async (tx) => {
			const row = takeFirstOrThrow(
				await tx
					.insert(users)
					.values({
						kind: "service",
						settings: {},
						username: normalizeUsername(values.username),
					})
					.returning({ id: users.id }),
			);
			await insertGroupMemberships(tx, row.id, values);
			return row.id;
		})
		.catch((error: unknown) => {
			if (isUniqueViolation(error, ["users_username_key"])) {
				throw new UserConflictError();
			}
			throw error;
		});

	await emit("users", userId, "create");

	return getServiceAccount(db, userId);
}

/** Update a service account's username, groups, or activation. */
export async function updateServiceAccount(
	db: Db,
	userId: number,
	values: UserUpdateValues,
): Promise<ServiceAccount> {
	await updatePrincipal(db, userId, "service", values);

	return getServiceAccount(db, userId);
}

/**
 * Convert a human user to a service account, in one transaction. Nothing
 * converts it back.
 *
 * The row keeps its id, username, groups, rights, and activation, so earlier
 * work stays attributed to it. Every credential goes, including API keys, as
 * the person may still hold them. The administrator role goes because a
 * service gets permissions only from groups. The email address goes so that the
 * person can be invited again with it.
 *
 * `issuerUserId` is checked here as well as at the boundary, so a target
 * promoted to administrator after that check can't be converted by an issuer
 * without the `full` role.
 *
 * Throws {@link UserNotFoundError} for an unknown user or a principal that is
 * not human, {@link PendingAccountError} for an account that has not completed
 * setup, `ServiceUsernameError` for a username that API key authentication
 * refuses, {@link ServiceAccountConversionForbiddenError} for an issuer who
 * targets themselves or lacks the required role, and
 * `LastFullAdministratorError` for the last full administrator.
 */
export async function convertUserToServiceAccount(
	db: Db,
	userId: number,
	issuerUserId: number,
): Promise<ServiceAccount> {
	await db.transaction(async (tx) => {
		await lockUserSetupCredentials(tx, userId);
		await assertFullAdministratorRemains(tx, userId);

		const [user] = await tx
			.select({
				administratorRole: users.administratorRole,
				username: users.username,
			})
			.from(users)
			.where(and(eq(users.id, userId), humanPrincipalFilter()))
			.for("update");

		if (!user) {
			throw new UserNotFoundError();
		}
		if (user.username === null) {
			throw new PendingAccountError();
		}
		assertServiceUsername(user.username);

		const [issuer] = await tx
			.select({ administratorRole: users.administratorRole })
			.from(users)
			.where(eq(users.id, issuerUserId))
			.limit(1);
		const refusal = getUserOperationRefusal(
			{
				id: issuerUserId,
				administratorRole: issuer?.administratorRole ?? null,
			},
			{ id: userId, administratorRole: user.administratorRole },
			"service_account_convert",
		);
		if (refusal) {
			throw new ServiceAccountConversionForbiddenError();
		}

		await Promise.all([
			deleteUserCredentials(tx, userId),
			tx.delete(authAccounts).where(eq(authAccounts.userId, userId)),
			tx
				.update(users)
				.set({
					accessRevokedAt: null,
					administratorRole: null,
					authMigratedAt: null,
					email: "",
					emailVerified: false,
					image: null,
					kind: "service",
					lastPasswordChange: null,
					password: null,
					passwordChangeRequired: false,
					twoFactorEnabled: null,
				})
				.where(eq(users.id, userId)),
		]);
	});

	await emit("users", userId, "update");

	return getServiceAccount(db, userId);
}
