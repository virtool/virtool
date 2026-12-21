import {
	type AdministratorRoleName,
	type BrowserPrincipal,
	getUserOperationRefusal,
	type UserOperation,
} from "@virtool/contracts";
import { getAdministratorRole } from "@virtool/data/users/data";
import { ForbiddenError } from "../auth/middleware";
import { db } from "../composition";
import { ClientError } from "../errors";

/** The target of a user operation: a stored user, or one about to be invited. */
type UserOperationTarget =
	{ userId: number } | { administratorRole: AdministratorRoleName | null };

/**
 * Throw unless the caller may perform `operation` on `target`.
 *
 * Every handler that administers a user calls this once. It covers the rules
 * that depend on the target, which a policy can't state: a caller can't lock
 * themselves out, and only a full administrator can act on an administrator.
 * The function's policy still has to state the lowest role.
 *
 * An unknown target passes, so the data function can report it as missing.
 */
export async function assertUserOperationAllowed(
	principal: BrowserPrincipal,
	target: UserOperationTarget,
	operation: UserOperation,
): Promise<void> {
	const [callerRole, targetRole] = await Promise.all([
		getAdministratorRole(db, principal.userId),
		"userId" in target
			? getAdministratorRole(db, target.userId)
			: target.administratorRole,
	]);

	const refusal = getUserOperationRefusal(
		{ id: principal.userId, administratorRole: callerRole },
		{
			id: "userId" in target ? target.userId : null,
			administratorRole: targetRole,
		},
		operation,
	);

	if (refusal?.reason === "own_account") {
		throw new ClientError(refusal.message, 400);
	}
	if (refusal) {
		throw new ForbiddenError();
	}
}
