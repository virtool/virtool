import { normalizeUsername } from "@virtool/contracts";
import { and, eq, ne } from "drizzle-orm";
import type { Db } from "../db/pg";
import { authAccounts } from "../db/schema/auth";
import { users } from "../db/schema/users";
import { hashPassword, needsRehash, verifyPassword } from "./password";

/** The `provider_id` Better Auth gives a password account. */
export const CREDENTIAL_PROVIDER_ID = "credential";

/** The sign-in credentials whose stored hash {@link upgradePasswordHash} replaces. */
export type UpgradePasswordHashInput = {
	username: string;
	password: string;
};

/**
 * Replace a user's outdated password hash after the user signs in with it.
 *
 * The password is checked again against the stored hash, so a caller cannot
 * write a hash for a password it did not prove. Both copies of the hash change
 * in one transaction, and each changes only while it still holds the hash
 * that was checked, so a password set during the upgrade is never overwritten.
 *
 * Returns whether the hash was replaced.
 */
export async function upgradePasswordHash(
	db: Db,
	{ username, password }: UpgradePasswordHashInput,
): Promise<boolean> {
	const [user] = await db
		.select({ id: users.id, password: users.password })
		.from(users)
		.where(eq(users.username, normalizeUsername(username)))
		.limit(1);

	if (
		!user?.password ||
		!needsRehash(user.password) ||
		!(await verifyPassword(password, user.password))
	) {
		return false;
	}

	const previous = user.password;
	const hashed = await hashPassword(password);

	return db.transaction(async (tx) => {
		const updated = await tx
			.update(users)
			.set({ password: hashed })
			.where(and(eq(users.id, user.id), eq(users.password, previous)))
			.returning({ id: users.id });

		if (updated.length === 0) {
			return false;
		}

		await tx
			.update(authAccounts)
			.set({ password: hashed.toString("utf8"), updatedAt: new Date() })
			.where(
				and(
					eq(authAccounts.userId, user.id),
					eq(authAccounts.providerId, CREDENTIAL_PROVIDER_ID),
					eq(authAccounts.password, previous.toString("utf8")),
				),
			);

		return true;
	});
}

/** A user's stored password hash, as read before a sign-in verifies it. */
export type StoredPassword = {
	userId: number;
	hash: Buffer;
};

/** Read the stored password hash for a username, or `null` if there is none. */
export async function getStoredPassword(
	db: Db,
	username: string,
): Promise<StoredPassword | null> {
	const [user] = await db
		.select({ userId: users.id, hash: users.password })
		.from(users)
		.where(eq(users.username, normalizeUsername(username)))
		.limit(1);

	return user?.hash ? { userId: user.userId, hash: user.hash } : null;
}

/**
 * Record whether a user must replace their password before they can continue.
 *
 * Call this only after the password is verified, and before
 * {@link upgradePasswordHash} replaces the hash. The flag changes only while
 * the user still has the stored hash, so a password set during the sign-in is
 * never marked for the password that it replaced.
 */
export async function setPasswordChangeRequired(
	db: Db,
	{ userId, hash }: StoredPassword,
	required: boolean,
): Promise<void> {
	await db
		.update(users)
		.set({ passwordChangeRequired: required })
		.where(
			and(
				eq(users.id, userId),
				eq(users.password, hash),
				ne(users.passwordChangeRequired, required),
			),
		);
}
