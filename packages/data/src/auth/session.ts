import { getAuthenticatingKinds } from "@virtool/contracts";
import { and, desc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";

import type { DbOrTx } from "../db/pg";
import { authPasskeys, authSessions } from "../db/schema/auth";
import { settings } from "../db/schema/settings";
import { users } from "../db/schema/users";
import { nowUtc } from "../db/time";
import { selectSetUpUsername } from "../users/username";

/** A live Better Auth session resolved with the database clock. */
export type ResolvedBrowserSession = {
	sessionId: number;
	userId: number;
	username: string;
	createdAt: Date;
	/** Whether the user must replace a password that breaks the password policy. */
	passwordChangeRequired: boolean;
	/** Whether the live MFA policy restricts this session to TOTP enrollment. */
	mfaEnrollmentRequired: boolean;
};

/**
 * Whether the live MFA policy restricts the joined `users` row to TOTP
 * enrollment. Read with the session rather than from a cached policy, so a
 * policy change, a TOTP disable, or the removal of the last passkey restricts
 * every live session on its next request. A missing settings row means the
 * `optional` default.
 *
 * Confirmed TOTP or any passkey satisfies the policy, because every passkey
 * ceremony requires user verification.
 *
 * Drizzle leaves column names unqualified in a single-table select, where a
 * bare `id` in the subquery would resolve to `auth_passkeys.id`, so the
 * correlation names both tables.
 */
export const mfaEnrollmentRequired = sql<boolean>`(
	coalesce((select ${settings.mfaPolicy} from ${settings} where ${settings.id} = 1), 'optional') = 'required'
	and not coalesce(${users.twoFactorEnabled}, false)
	and not exists (
		select 1 from ${authPasskeys}
		where ${authPasskeys}.${sql.identifier(authPasskeys.userId.name)} = ${users}.${sql.identifier(users.id.name)}
	)
)`;

/** A live Better Auth session row safe for account-session display shaping. */
export type ActiveBrowserSessionRow = {
	id: number;
	ipAddress: string | null;
	userAgent: string | null;
	createdAt: Date;
	updatedAt: Date;
	expiresAt: Date;
};

/** List one user's live Better Auth sessions with the current row first. */
export async function findActiveBrowserSessions(
	db: DbOrTx,
	userId: number,
	currentSessionId: number,
): Promise<ActiveBrowserSessionRow[]> {
	return db
		.select({
			id: authSessions.id,
			ipAddress: authSessions.ipAddress,
			userAgent: authSessions.userAgent,
			createdAt: authSessions.createdAt,
			updatedAt: authSessions.updatedAt,
			expiresAt: authSessions.expiresAt,
		})
		.from(authSessions)
		.where(
			and(
				eq(authSessions.userId, userId),
				sql`${authSessions.expiresAt} > ${nowUtc()}`,
			),
		)
		.orderBy(
			desc(sql`${authSessions.id} = ${currentSessionId}`),
			desc(authSessions.updatedAt),
			desc(authSessions.id),
		);
}

/** Delete a user's selected live session, returning whether it was present. */
export async function deleteActiveBrowserSession(
	db: DbOrTx,
	userId: number,
	managementId: number,
): Promise<boolean> {
	const deleted = await db
		.delete(authSessions)
		.where(
			and(
				eq(authSessions.id, managementId),
				eq(authSessions.userId, userId),
				sql`${authSessions.expiresAt} > ${nowUtc()}`,
			),
		)
		.returning({ id: authSessions.id });
	return deleted.length === 1;
}

/** Delete every Better Auth session for a user except the current row. */
export async function deleteOtherBrowserSessions(
	db: DbOrTx,
	userId: number,
	currentSessionId: number,
): Promise<number> {
	const deleted = await db
		.delete(authSessions)
		.where(
			and(
				eq(authSessions.userId, userId),
				ne(authSessions.id, currentSessionId),
				sql`${authSessions.expiresAt} > ${nowUtc()}`,
				or(
					isNull(authSessions.replacementForSessionId),
					ne(authSessions.replacementForSessionId, currentSessionId),
				),
			),
		)
		.returning({ id: authSessions.id });
	return deleted.length;
}

/**
 * Lock and resolve the authoritative current session for a revocation transaction.
 *
 * The user row is locked before the session row. Credential changes lock the
 * user row and then delete every session, so the same order prevents a
 * deadlock with them and with a concurrent revocation from another session.
 * `NO KEY UPDATE` does not block the foreign-key check of a new sign-in.
 */
export async function resolveBrowserSessionForUpdate(
	db: DbOrTx,
	sessionId: number,
	userId: number,
): Promise<ResolvedBrowserSession | null> {
	await db
		.select({ id: users.id })
		.from(users)
		.where(eq(users.id, userId))
		.for("no key update");

	const [row] = await db
		.select({
			sessionId: authSessions.id,
			userId: authSessions.userId,
			username: selectSetUpUsername(users.username),
			createdAt: authSessions.createdAt,
			mfaEnrollmentRequired,
			passwordChangeRequired: users.passwordChangeRequired,
		})
		.from(authSessions)
		.innerJoin(users, eq(users.id, authSessions.userId))
		.where(
			and(
				eq(authSessions.id, sessionId),
				eq(authSessions.userId, userId),
				eq(users.active, true),
				eq(users.lifecycleState, "normal"),
				inArray(users.kind, getAuthenticatingKinds("sign_in")),
				sql`${authSessions.expiresAt} > ${nowUtc()}`,
			),
		)
		.limit(1)
		.for("update", { of: authSessions });

	return row ?? null;
}

/** Resolve a live Better Auth session and its active user authoritatively. */
export async function resolveBrowserSession(
	db: DbOrTx,
	sessionId: number,
	userId: number,
): Promise<ResolvedBrowserSession | null> {
	const [row] = await db
		.select({
			sessionId: authSessions.id,
			userId: authSessions.userId,
			username: selectSetUpUsername(users.username),
			createdAt: authSessions.createdAt,
			mfaEnrollmentRequired,
			passwordChangeRequired: users.passwordChangeRequired,
		})
		.from(authSessions)
		.innerJoin(users, eq(users.id, authSessions.userId))
		.where(
			and(
				eq(authSessions.id, sessionId),
				eq(authSessions.userId, userId),
				eq(users.active, true),
				eq(users.lifecycleState, "normal"),
				inArray(users.kind, getAuthenticatingKinds("sign_in")),
				sql`${authSessions.expiresAt} > ${nowUtc()}`,
			),
		)
		.limit(1);

	return row ?? null;
}

/** Rows removed per statement so the sweep does not hold every row lock at once. */
const SESSION_CLEANUP_BATCH_SIZE = 2_000;

/** Options for deleting expired application sessions. */
export type DeleteExpiredSessionsOptions = {
	/** Rows removed per statement. */
	batchSize?: number;
	/** Aborts the loop between batches. */
	signal?: AbortSignal;
};

/**
 * Delete every expired Better Auth session.
 *
 * Each batch autocommits when `db` is a database handle, keeping the delete
 * from holding every expired row lock until the full sweep finishes. Postgres
 * supplies the cutoff because `expires_at` is a naive UTC timestamp and
 * binding a JavaScript `Date` would cast it through the connection time zone.
 *
 * The outer expiry check protects a session that Better Auth refreshes after
 * the subquery selects it but before the delete acquires its row lock.
 */
export async function deleteExpiredSessions(
	db: DbOrTx,
	{
		batchSize = SESSION_CLEANUP_BATCH_SIZE,
		signal,
	}: DeleteExpiredSessionsOptions = {},
): Promise<number> {
	if (!Number.isInteger(batchSize) || batchSize < 1) {
		throw new RangeError(
			`batchSize must be a positive integer, got ${batchSize}`,
		);
	}

	let total = 0;

	for (;;) {
		signal?.throwIfAborted();

		const deleted = await db
			.delete(authSessions)
			.where(
				sql`${authSessions.expiresAt} <= ${nowUtc()} and ${authSessions.id} in (
					select id from ${authSessions}
					where expires_at <= ${nowUtc()}
					limit ${batchSize}
				)`,
			)
			.returning({ id: authSessions.id });

		total += deleted.length;

		if (deleted.length < batchSize) {
			return total;
		}
	}
}
