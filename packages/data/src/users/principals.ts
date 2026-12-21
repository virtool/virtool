import {
	SYSTEM_PRINCIPAL_USERNAME,
	UNKNOWN_PRINCIPAL_USERNAME,
	type UserKind,
} from "@virtool/contracts";
import { and, eq, inArray, or, type SQL } from "drizzle-orm";
import type { Db } from "../db/pg";
import { users } from "../db/schema/users";

/**
 * Principal kinds that can hold group membership and reference rights and be
 * chosen in an owner filter. `system` and `unknown` only appear as attribution.
 */
const GRANTABLE_KINDS: UserKind[] = ["human", "service"];

/** Match a `users` row that is a human. */
export function humanPrincipalFilter(): SQL {
	return eq(users.kind, "human");
}

/** Match a `users` row that can hold grants: a human or a service. */
export function grantablePrincipalFilter(): SQL {
	return inArray(users.kind, GRANTABLE_KINDS);
}

/** The user ids of the principals that every database is seeded with. */
export type SeededPrincipalIds = {
	/** The principal that holds lost attribution. */
	unknown: number;
	/** The system principal that acts for Virtool itself. */
	virtool: number;
};

/**
 * Get the ids of the seeded `unknown` and `virtool` principals.
 *
 * Ids differ between databases, because a principal can be a row converted
 * from an earlier release. Throws if either principal is missing, which means
 * the database has not been migrated.
 *
 * @public
 */
export async function getSeededPrincipalIds(
	db: Db,
): Promise<SeededPrincipalIds> {
	const rows = await db
		.select({ id: users.id, kind: users.kind })
		.from(users)
		.where(
			or(
				and(
					eq(users.username, UNKNOWN_PRINCIPAL_USERNAME),
					eq(users.kind, "unknown"),
				),
				and(
					eq(users.username, SYSTEM_PRINCIPAL_USERNAME),
					eq(users.kind, "system"),
				),
			),
		);

	const unknown = rows.find((row) => row.kind === "unknown");
	const virtool = rows.find((row) => row.kind === "system");

	if (!unknown || !virtool) {
		throw new Error("the seeded principals are missing");
	}

	return { unknown: unknown.id, virtool: virtool.id };
}
