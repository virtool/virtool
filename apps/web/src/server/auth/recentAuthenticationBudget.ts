import {
	clearRateLimit,
	getRateLimitKey,
	spendRateLimit,
} from "@virtool/data/auth/rateLimits";
import type { Db } from "@virtool/data/db/pg";

// Matches the lockout that Better Auth applies to TOTP at sign-in.
const FAILURE_RULE = { window: 900, max: 10 };

function getFailureKey(userId: number): string {
	return getRateLimitKey("step-up", "user", String(userId));
}

/**
 * Spend one attempt from the budget that limits guesses of a signed-in user's
 * password or TOTP code, and return whether the attempt is allowed.
 *
 * Spend before the check, so concurrent guesses can't overrun the budget. Call
 * {@link clearProofAttempts} after a correct proof.
 */
export function spendProofAttempt(db: Db, userId: number): Promise<boolean> {
	return spendRateLimit(db, getFailureKey(userId), FAILURE_RULE);
}

/** Give the budget back after a correct proof. */
export async function clearProofAttempts(
	db: Db,
	userId: number,
): Promise<void> {
	await clearRateLimit(db, getFailureKey(userId));
}
