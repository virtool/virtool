import { createServerFn } from "@tanstack/react-start";
import {
	ADMINISTRATOR_ROLE_NAMES,
	AVATAR_SOURCES,
	INVALID_EMAIL_MESSAGE,
	isValidEmail,
	normalizeEmail,
	PATHOSCOPE_COLUMNS,
	PasswordPolicyError,
	pageSchema,
	perPageSchema,
	REFERENCE_EXPORT_FASTA_HEADERS,
	REFERENCE_EXPORT_TABLE_FORMATS,
	rowIdSchema,
	SORT_DIRECTIONS,
	searchTermSchema,
	TIME_FORMATS,
	USER_ROLE_FILTERS,
	USER_SORT_FIELDS,
	USER_STATUSES,
} from "@virtool/contracts";
import { EmailInUseError } from "@virtool/data/auth/email";
import {
	AccessRevocationForbiddenError,
	resetUserTotp,
	revokeUserAccess,
	TotpNotEnrolledError,
} from "@virtool/data/auth/lifecycle";
import { LastFullAdministratorError } from "@virtool/data/users/administrators";
import {
	changePassword,
	findAdministeredUsers,
	findUsers,
	GroupMembershipError,
	getAccount,
	getUser,
	InvalidPasswordError,
	listAdministratorRoles,
	listUsers,
	PendingAccountError,
	setAdministratorRole,
	UserConflictError,
	UserNotFoundError,
	updateAccountSettings,
	updateUser,
} from "@virtool/data/users/data";
import {
	createPendingInvitation,
	deletePendingUser,
	getInvitation,
	InvitationNotEligibleError,
	InvitationNotFoundError,
	regenerateInvitation,
} from "@virtool/data/users/invitations";
import { z } from "zod";
import { recordAccountLifecycle } from "../accountLifecycleTelemetry";
import { PROTECTED_OPERATIONS } from "../auth/freshness";
import {
	adminRole,
	authenticated,
	passwordChangeOnly,
	recentlyAuthenticated,
} from "../auth/policy";
import {
	clearProofAttempts,
	spendProofAttempt,
} from "../auth/recentAuthenticationBudget";
import { checkConfiguredPassword } from "../auth/service";
import { createReplacementSession } from "../auth/sessionActions";
import { checkReservedUsername, checkUsername } from "../auth/username";
import { getReleaseDate } from "../changelog/release";
import { db, keyring } from "../composition";
import { config } from "../config";
import { isEmailDeliveryAvailable } from "../email/delivery";
import { ClientError } from "../errors";
import { excludeIdsSchema } from "../validation";
import { assertUserOperationAllowed } from "./operations";

const administratorRoleSchema = z.enum(ADMINISTRATOR_ROLE_NAMES);

const userIdSchema = z.object({
	userId: rowIdSchema,
});

const findUsersSchema = z
	.object({
		term: searchTermSchema,
		page: pageSchema,
		perPage: perPageSchema,
		statuses: z
			.array(z.enum(USER_STATUSES))
			.max(USER_STATUSES.length)
			.default([]),
		roles: z
			.array(z.enum(USER_ROLE_FILTERS))
			.max(USER_ROLE_FILTERS.length)
			.default([]),
		sort: z.enum(USER_SORT_FIELDS).default("username"),
		direction: z.enum(SORT_DIRECTIONS).default("ascending"),
	})
	.optional();

const searchUsersSchema = z
	.object({
		term: searchTermSchema,
		page: pageSchema,
		perPage: perPageSchema,
		excludeIds: excludeIdsSchema,
	})
	.optional();

const accountSettingsSchema = z
	.object({
		pathoscopeColumns: z
			.array(z.enum(PATHOSCOPE_COLUMNS))
			.refine(
				(columns) =>
					columns.length > 0 && new Set(columns).size === columns.length,
				"Columns must be unique and include at least one",
			),
		preferAcronym: z.boolean(),
		quickAnalyzeWorkflow: z.enum(["nuvs", "pathoscope"]),
		referenceExportFastaHeader: z.enum(REFERENCE_EXPORT_FASTA_HEADERS),
		referenceExportTableFormat: z.enum(REFERENCE_EXPORT_TABLE_FORMATS),
		showIds: z.boolean(),
		showVersions: z.boolean(),
		skipQuickAnalyzeDialog: z.boolean(),
		timeFormat: z.enum(TIME_FORMATS),
		avatarSource: z.enum(AVATAR_SOURCES),
	})
	.partial();

// The password policy is enforced by checkConfiguredPassword in the handlers
// below, not here — see that function for why the validator is the wrong place
// for it.
const createUserSchema = z.object({
	email: z.string().trim().min(1).max(254),
	administratorRole: administratorRoleSchema.nullable().optional(),
	groups: z.array(rowIdSchema).default([]),
	primaryGroup: rowIdSchema.nullable().optional(),
	deliveryIntent: z.enum(["copy_only", "email"]),
});

const updateUserSchema = userIdSchema.extend({
	active: z.boolean().optional(),
	username: z.string().trim().min(1).optional(),
	groups: z.array(rowIdSchema).optional(),
	primaryGroup: rowIdSchema.nullable().optional(),
});

const accountUsernameSchema = z.object({
	username: z.string().trim().min(1),
});

// The password policy is enforced by checkConfiguredPassword in the handler,
// not here. `oldPassword` carries no length rule at all: it authenticates the
// password the user already has, and if the minimum were raised, checking it
// here would lock a user with a shorter existing password out of the very form
// that would replace it.
const changePasswordSchema = z.object({
	oldPassword: z.string().min(1),
	password: z.string(),
});

const setAdministratorRoleSchema = userIdSchema.extend({
	role: administratorRoleSchema.nullable(),
});

function rethrowAsHttp(err: unknown): never {
	if (err instanceof PasswordPolicyError) {
		throw new ClientError(err.message, 400);
	}
	if (err instanceof InvalidPasswordError) {
		throw new ClientError("Invalid credentials", 400);
	}
	if (err instanceof UserNotFoundError) {
		throw new ClientError("User not found.", 404);
	}
	if (err instanceof UserConflictError) {
		throw new ClientError("User already exists.", 409);
	}
	if (err instanceof EmailInUseError) {
		throw new ClientError("Email address is already in use.", 409);
	}
	if (err instanceof GroupMembershipError) {
		throw new ClientError("User is not a member of group.", 400);
	}
	if (err instanceof PendingAccountError) {
		throw new ClientError("User has not completed account setup.", 409);
	}
	if (err instanceof AccessRevocationForbiddenError) {
		throw new ClientError("Forbidden", 403);
	}
	if (err instanceof LastFullAdministratorError) {
		throw new ClientError("Cannot remove the last full administrator.", 409);
	}
	if (err instanceof TotpNotEnrolledError) {
		throw new ClientError("User has no two-factor authentication.", 409);
	}
	if (
		err instanceof InvitationNotEligibleError ||
		err instanceof InvitationNotFoundError
	) {
		throw new ClientError("Invitation is not available.", 409);
	}
	throw err;
}

function getSetupUrl(token: string): string {
	return `${config.publicOrigin}/account-setup#token=${token}`;
}

export const listAdministratorRolesFn = createServerFn({ method: "POST" })
	.middleware([adminRole("base")])
	.handler(async () => listAdministratorRoles());

/** Whether invitation email can currently be delivered. */
export const getInvitationEmailAvailabilityFn = createServerFn({
	method: "POST",
})
	.middleware([adminRole("users")])
	.handler(isEmailDeliveryAvailable);

// Any authenticated user can see who else exists — the handles are already
// visible on samples, jobs, and analyses they can read.
export const listUsersFn = createServerFn({ method: "POST" })
	.middleware([authenticated()])
	.handler(async () => listUsers(db));

export const findUsersFn = createServerFn({ method: "POST" })
	.middleware([adminRole("users")])
	.validator(findUsersSchema)
	.handler(async ({ data }) => findAdministeredUsers(db, data ?? {}));

// A paginated user search any signed-in user may run: authenticated, with no
// administrator filter. Backs the reference member picker, where a non-admin
// who holds `modify` on a reference searches users to add. `findUsersFn` above
// is the stricter administrator-only variant used by the user administration
// views.
export const searchUsersFn = createServerFn({ method: "POST" })
	.middleware([authenticated()])
	.validator(searchUsersSchema)
	.handler(async ({ data }) =>
		findUsers(db, {
			term: data?.term ?? "",
			page: data?.page ?? 1,
			perPage: data?.perPage ?? 25,
			excludeIds: data?.excludeIds ?? [],
		}),
	);

// Not on the authentication exception list, so an anonymous call gets a 401.
// The login wall and the authenticated route guard both rely on that: a
// rejected call is how they learn there is no session.
export const getAccountFn = createServerFn({ method: "POST" })
	.middleware([authenticated()])
	.handler(async ({ context }) => getAccount(db, context.principal.userId));

export const getUserFn = createServerFn({ method: "POST" })
	.middleware([adminRole("users")])
	.validator(userIdSchema)
	.handler(async ({ data }) => {
		try {
			return await getUser(db, data.userId);
		} catch (err) {
			// `throw` keeps the handler's inferred return type `User` rather than
			// `User | undefined`, so suspense consumers get a non-nullable user.
			throw rethrowAsHttp(err);
		}
	});

export const createUserFn = createServerFn({ method: "POST" })
	.middleware([
		adminRole("users"),
		recentlyAuthenticated(PROTECTED_OPERATIONS.invitationLinkIssue),
	])
	.validator(createUserSchema)
	.handler(async ({ context, data }) => {
		await assertUserOperationAllowed(
			context.principal,
			{ administratorRole: data.administratorRole ?? null },
			"invitation_manage",
		);
		const email = normalizeEmail(data.email);
		if (!isValidEmail(email)) {
			throw new ClientError(INVALID_EMAIL_MESSAGE, 400);
		}

		try {
			const result = await createPendingInvitation(db, {
				email,
				administratorRole: data.administratorRole,
				groups: data.groups,
				primaryGroup: data.primaryGroup,
				lastSeenChangelogAt: getReleaseDate(),
				deliveryIntent: data.deliveryIntent,
				deliveryAvailable: await isEmailDeliveryAvailable(),
				issuerUserId: context.principal.userId,
				keyring,
				getSetupUrl,
			});
			recordAccountLifecycle({
				operation: "invitation_create",
				outcome: result.invitation.delivery,
				message: "account invitation created",
				invitationId: result.invitation.id,
				userId: result.user.id,
				issuerUserId: context.principal.userId,
			});
			return result;
		} catch (err) {
			recordAccountLifecycle({
				operation: "invitation_create",
				outcome: "failure",
				message: "account invitation creation failed",
			});
			throw rethrowAsHttp(err);
		}
	});

export const getInvitationFn = createServerFn({ method: "POST" })
	.middleware([adminRole("users")])
	.validator(userIdSchema)
	.handler(async ({ context, data }) => {
		try {
			await assertUserOperationAllowed(
				context.principal,
				{ userId: data.userId },
				"invitation_manage",
			);
			return await getInvitation(db, data.userId);
		} catch (err) {
			throw rethrowAsHttp(err);
		}
	});

const invitationMutationSchema = userIdSchema.extend({
	deliveryIntent: z.enum(["copy_only", "email"]).optional(),
});

export const regenerateInvitationFn = createServerFn({ method: "POST" })
	.middleware([
		adminRole("users"),
		recentlyAuthenticated(PROTECTED_OPERATIONS.invitationLinkIssue),
	])
	.validator(invitationMutationSchema)
	.handler(async ({ context, data }) => {
		try {
			await assertUserOperationAllowed(
				context.principal,
				{ userId: data.userId },
				"invitation_manage",
			);
			const result = await regenerateInvitation(db, data.userId, {
				issuerUserId: context.principal.userId,
				deliveryIntent: data.deliveryIntent ?? "copy_only",
				deliveryAvailable: await isEmailDeliveryAvailable(),
				keyring,
				getSetupUrl,
			});
			recordAccountLifecycle({
				operation: "invitation_regenerate",
				outcome: result.invitation.delivery,
				message: "account invitation regenerated",
				invitationId: result.invitation.id,
				userId: data.userId,
				issuerUserId: context.principal.userId,
			});
			return result;
		} catch (err) {
			recordAccountLifecycle({
				operation: "invitation_regenerate",
				outcome: "failure",
				message: "account invitation regeneration failed",
				userId: data.userId,
			});
			throw rethrowAsHttp(err);
		}
	});

export const deletePendingUserFn = createServerFn({ method: "POST" })
	.middleware([
		adminRole("users"),
		recentlyAuthenticated(PROTECTED_OPERATIONS.invitationLinkIssue),
	])
	.validator(userIdSchema)
	.handler(async ({ context, data }) => {
		try {
			await assertUserOperationAllowed(
				context.principal,
				{ userId: data.userId },
				"invitation_manage",
			);
			await deletePendingUser(db, data.userId);
			recordAccountLifecycle({
				operation: "invitation_delete",
				outcome: "success",
				message: "pending user deleted",
				userId: data.userId,
				issuerUserId: context.principal.userId,
			});
			return null;
		} catch (err) {
			recordAccountLifecycle({
				operation: "invitation_delete",
				outcome: "failure",
				message: "pending user deletion failed",
				userId: data.userId,
			});
			throw rethrowAsHttp(err);
		}
	});

export const updateUserFn = createServerFn({ method: "POST" })
	.middleware([
		adminRole("users"),
		recentlyAuthenticated(PROTECTED_OPERATIONS.userUpdate),
	])
	.validator(updateUserSchema)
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
			return await updateUser(db, userId, values);
		} catch (err) {
			throw rethrowAsHttp(err);
		}
	});

/**
 * Change the signed-in user's username.
 *
 * The username is the password sign-in identifier, so the change needs a
 * recent authentication.
 */
export const updateAccountUsernameFn = createServerFn({ method: "POST" })
	.middleware([
		recentlyAuthenticated(PROTECTED_OPERATIONS.accountUsernameChange),
	])
	.validator(accountUsernameSchema)
	.handler(async ({ context, data }) => {
		checkUsername(data.username);
		checkReservedUsername(data.username);

		try {
			return await updateUser(db, context.principal.userId, {
				username: data.username,
			});
		} catch (err) {
			throw rethrowAsHttp(err);
		}
	});

export const updateAccountSettingsFn = createServerFn({ method: "POST" })
	.middleware([authenticated()])
	.validator(accountSettingsSchema)
	.handler(async ({ context, data }) => {
		try {
			return await updateAccountSettings(db, context.principal.userId, data);
		} catch (err) {
			throw rethrowAsHttp(err);
		}
	});

export const changePasswordFn = createServerFn({ method: "POST" })
	.middleware([
		recentlyAuthenticated(PROTECTED_OPERATIONS.accountPasswordChange),
	])
	.validator(changePasswordSchema)
	.handler(async ({ context, data }) => {
		try {
			await checkConfiguredPassword(db, data.password);
			return await replacePassword(context.principal.userId, data);
		} catch (err) {
			throw rethrowAsHttp(err);
		}
	});

/**
 * Replace a password that breaks the password policy, which lifts the
 * restriction on the user's session.
 *
 * The session can be older than a recent-authentication check allows, so the
 * current password is the proof of identity here. It spends from the same
 * budget as that check, or an old session could guess the password forever.
 */
export const changeRequiredPasswordFn = createServerFn({ method: "POST" })
	.middleware([passwordChangeOnly()])
	.validator(changePasswordSchema)
	.handler(async ({ context, data }) => {
		const { userId } = context.principal;

		try {
			await checkConfiguredPassword(db, data.password);

			if (!(await spendProofAttempt(db, userId))) {
				throw new ClientError("Too many attempts. Wait and try again.", 429);
			}

			const account = await replacePassword(userId, data);
			await clearProofAttempts(db, userId);
			return account;
		} catch (err) {
			throw rethrowAsHttp(err);
		}
	});

async function replacePassword(
	userId: number,
	{ oldPassword, password }: z.infer<typeof changePasswordSchema>,
) {
	const account = await changePassword(db, { userId, oldPassword, password });

	// Not a fresh sign-in: that would send a TOTP-enrolled user to the
	// second-factor challenge with no session.
	await createReplacementSession(userId);

	return account;
}

export const setAdministratorRoleFn = createServerFn({ method: "POST" })
	.middleware([
		adminRole("full"),
		recentlyAuthenticated(PROTECTED_OPERATIONS.administratorRoleSet),
	])
	.validator(setAdministratorRoleSchema)
	.handler(async ({ context, data }) => {
		await assertUserOperationAllowed(
			context.principal,
			{ userId: data.userId },
			"role_set",
		);

		try {
			return await setAdministratorRole(db, data.userId, data.role);
		} catch (err) {
			throw rethrowAsHttp(err);
		}
	});

/**
 * Remove a user's TOTP enrollment and recovery codes, and end their sessions.
 *
 * For a user who has lost both their authenticator and their recovery codes.
 * An administrator resets their own factor through the account settings
 * instead, so this refuses the caller's own account.
 *
 * A factor row without `users.two_factor_enabled` is an abandoned enrollment.
 * It doesn't lock the user out, because the next enrollment replaces it, so
 * there is nothing to reset.
 */
export const resetUserTotpFn = createServerFn({ method: "POST" })
	.middleware([
		adminRole("full"),
		recentlyAuthenticated(PROTECTED_OPERATIONS.totpReset),
	])
	.validator(userIdSchema)
	.handler(async ({ context, data }) => {
		await assertUserOperationAllowed(
			context.principal,
			{ userId: data.userId },
			"totp_reset",
		);

		try {
			const user = await resetUserTotp(db, data.userId);
			recordAccountLifecycle({
				operation: "totp_reset",
				outcome: "success",
				message: "user totp reset",
				userId: data.userId,
				issuerUserId: context.principal.userId,
			});
			return user;
		} catch (err) {
			recordAccountLifecycle({
				operation: "totp_reset",
				outcome: "failure",
				message: "user totp reset failed",
				userId: data.userId,
			});
			throw rethrowAsHttp(err);
		}
	});

/**
 * Remove every credential and session a user holds.
 *
 * For a compromised account. An administrator target needs the `full` role.
 * This refuses the caller's own account.
 */
export const revokeUserAccessFn = createServerFn({ method: "POST" })
	.middleware([
		adminRole("users"),
		recentlyAuthenticated(PROTECTED_OPERATIONS.accessRevoke),
	])
	.validator(userIdSchema)
	.handler(async ({ context, data }) => {
		await assertUserOperationAllowed(
			context.principal,
			{ userId: data.userId },
			"access_revoke",
		);

		try {
			const user = await revokeUserAccess(
				db,
				data.userId,
				context.principal.userId,
			);
			recordAccountLifecycle({
				operation: "access_revoke",
				outcome: "success",
				message: "user access revoked",
				userId: data.userId,
				issuerUserId: context.principal.userId,
			});
			return user;
		} catch (err) {
			recordAccountLifecycle({
				operation: "access_revoke",
				outcome: "failure",
				message: "user access revocation failed",
				userId: data.userId,
				issuerUserId: context.principal.userId,
			});
			throw rethrowAsHttp(err);
		}
	});
