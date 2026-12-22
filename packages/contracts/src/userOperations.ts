import type { AdministratorRoleName } from "./administrators";

/** An administrative operation that acts on a user. */
export type UserOperation =
	| "access_revoke"
	| "deactivate"
	| "invitation_manage"
	| "recovery_link_manage"
	| "role_set"
	| "service_account_convert"
	| "totp_reset"
	| "update";

/** A user as the operation rules see them, as either the caller or the target. */
export type UserOperationParty = {
	/** Null for a target that has no account yet. */
	id: number | null;
	administratorRole: AdministratorRoleName | null;
};

/** The reason a caller can't perform an operation on a user. */
export type UserOperationRefusal =
	{ reason: "own_account"; message: string } | { reason: "insufficient_role" };

/**
 * The operations a caller can't perform on their own account, each with the
 * message that explains the refusal.
 */
const OWN_ACCOUNT_REFUSALS: Partial<Record<UserOperation, string>> = {
	access_revoke: "Cannot revoke own access",
	deactivate: "Cannot deactivate own account",
	role_set: "Cannot change own role",
	service_account_convert: "Cannot convert own account",
	totp_reset: "Cannot reset own two-factor authentication",
};

/**
 * Get the reason `caller` can't perform `operation` on `target`, or null if the
 * rules that depend on the target allow it.
 *
 * A caller can't lock themselves out of their own account, and only a full
 * administrator can act on an administrator. This doesn't check the lowest role
 * that the operation itself needs, or that a full administrator remains.
 */
export function getUserOperationRefusal(
	caller: UserOperationParty,
	target: UserOperationParty,
	operation: UserOperation,
): UserOperationRefusal | null {
	const message = OWN_ACCOUNT_REFUSALS[operation];

	if (message !== undefined && caller.id !== null && caller.id === target.id) {
		return { reason: "own_account", message };
	}

	if (
		target.administratorRole !== null &&
		caller.administratorRole !== "full"
	) {
		return { reason: "insufficient_role" };
	}

	return null;
}
