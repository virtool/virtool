import { and, asc, eq, isNull } from "drizzle-orm";
import type { DbOrTx } from "../db/pg";
import { users } from "../db/schema/users";
import { AppError } from "../errors";

/** Thrown when a change would leave no full administrator who can sign in. */
export class LastFullAdministratorError extends AppError {}

/**
 * Throw {@link LastFullAdministratorError} if `userId` is the only active,
 * set-up human with the `full` role whose access is not revoked.
 *
 * Call it inside the transaction that demotes, deactivates, or revokes the
 * user, before that transaction locks any other user row. It locks every
 * counted row in id order, so a concurrent removal waits for this one to
 * commit, re-reads the rows, and then no longer counts the removed user.
 * Locking in one order keeps two removals from deadlocking.
 *
 * Other principal kinds never count: nobody can sign in as one to manage the
 * instance.
 */
export async function assertFullAdministratorRemains(
	tx: DbOrTx,
	userId: number,
): Promise<void> {
	const administrators = await tx
		.select({ id: users.id })
		.from(users)
		.where(
			and(
				eq(users.administratorRole, "full"),
				eq(users.kind, "human"),
				eq(users.active, true),
				eq(users.lifecycleState, "normal"),
				isNull(users.accessRevokedAt),
			),
		)
		.orderBy(asc(users.id))
		.for("update");

	if (administrators.length === 1 && administrators[0]?.id === userId) {
		throw new LastFullAdministratorError();
	}
}
