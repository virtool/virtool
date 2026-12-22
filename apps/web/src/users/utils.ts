import {
	type Account,
	type AdministeredUser,
	getUserOperationRefusal,
	hasSufficientAdminRole,
	type User,
	type UserOperation,
	type UserRoleFilter,
	type UserStatus,
} from "@virtool/contracts";

/** The display name of each account state. */
export const userStatusDisplayNames: Record<UserStatus, string> = {
	active: "Active",
	invited: "Invited",
	deactivated: "Deactivated",
};

/** The display name of each role filter. */
export const userRoleDisplayNames: Record<UserRoleFilter, string> = {
	full: "Full",
	settings: "Settings",
	users: "Users",
	base: "Base",
	none: "None",
};

/** Get the account state the user administration list shows for a user. */
export function getUserStatus(
	user: Pick<AdministeredUser, "active" | "lifecycleState">,
): UserStatus {
	if (!user.active) {
		return "deactivated";
	}

	return user.lifecycleState === "pending" ? "invited" : "active";
}

/** Build the account setup link for a newly issued invitation token. */
export function getAccountSetupUrl(token: string): string {
	return `${window.location.origin}/account-setup#token=${token}`;
}

/**
 * Whether the account can perform an operation on a user, by the same rules
 * the server applies to the target. The lowest role the operation needs is a
 * separate check.
 */
export function canManageUser(
	account: Pick<Account, "administratorRole" | "id"> | undefined,
	user: Pick<User, "administratorRole" | "id">,
	operation: UserOperation,
): boolean {
	return (
		account !== undefined &&
		getUserOperationRefusal(account, user, operation) === null
	);
}

/** Whether the account can open and edit a user in user administration. */
export function canEditUser(
	account: Pick<Account, "administratorRole" | "id"> | undefined,
	user: Pick<User, "administratorRole" | "id">,
): boolean {
	return (
		account !== undefined &&
		hasSufficientAdminRole("users", account.administratorRole) &&
		canManageUser(account, user, "update")
	);
}

/**
 * Whether the account can reset a user's TOTP: only a full administrator, only
 * for another user, and only once that user has enrolled.
 */
export function canResetTotp(
	account: Pick<Account, "administratorRole" | "id"> | undefined,
	user: Pick<User, "administratorRole" | "id"> & { twoFactorEnabled: boolean },
): boolean {
	return (
		user.twoFactorEnabled &&
		account !== undefined &&
		hasSufficientAdminRole("full", account.administratorRole) &&
		canManageUser(account, user, "totp_reset")
	);
}

/**
 * The groups left once a user leaves one, and whether that clears the
 * primary group.
 */
export function getGroupRemoval(
	memberIds: number[],
	primaryGroupId: number | null,
	groupId: number,
): { groups: number[]; clearsPrimary: boolean } {
	return {
		groups: memberIds.filter((memberId) => memberId !== groupId),
		clearsPrimary: primaryGroupId === groupId,
	};
}
