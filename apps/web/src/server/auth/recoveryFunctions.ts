import { createHmac } from "node:crypto";

import { createServerFn } from "@tanstack/react-start";
import { normalizeUsername, PasswordTooShortError } from "@virtool/contracts";
import {
	beginEmailVerification,
	completeEmailVerification,
	EmailChangeAccountMismatchError,
	EmailVerificationError,
	EmailVerificationRateLimitedError,
	EmailVerificationUnavailableError,
	inspectEmailVerificationLink,
} from "@virtool/data/auth/emailVerification";
import { EmailInUseError } from "@virtool/data/auth/lifecycle";
import {
	completePasswordRecovery,
	getSelfServiceRecoveryTarget,
	inspectRecoveryLink,
	issueRecoveryLink,
	RecoveryDeliveryUnavailableError,
	RecoveryNotEligibleError,
	RecoveryPasswordReuseError,
	RecoveryRecentlyIssuedError,
	revokeAdministratorRecoveryLinks,
} from "@virtool/data/auth/recovery";
import { checkRecoveryRequestBudget } from "@virtool/data/auth/recoveryRateLimit";
import { SetupCredentialError } from "@virtool/data/auth/setup";
import { users } from "@virtool/data/db/schema/users";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db, keyring } from "../composition";
import { config } from "../config";
import {
	getPublicLink,
	getVerificationUrl,
	isEmailDeliveryAvailable,
} from "../email/delivery";
import { ClientError } from "../errors";
import { rowIdSchema } from "../validation";
import { PROTECTED_OPERATIONS } from "./freshness";
import { getClientIp } from "./ip";
import { requireAdminRole } from "./middleware";
import {
	adminRole,
	authenticated,
	open,
	recentlyAuthenticated,
} from "./policy";
import { checkConfiguredPasswordLength } from "./service";

const tokenSchema = z.string().max(256);
const recoveryRequestSchema = z.object({
	username: z.string().trim().max(128),
});
const recoveryCompletionSchema = z.object({
	token: tokenSchema,
	password: z.string(),
	purpose: z.enum(["password_recovery", "administrator_recovery"]),
});
const emailChallengeSchema = z.object({ email: z.string().trim().max(254) });
const emailTokenSchema = z.object({ token: tokenSchema });
const recoveryTokenSchema = z.object({
	token: tokenSchema,
	purpose: z.enum(["password_recovery", "administrator_recovery"]),
});
const userIdSchema = z.object({ userId: rowIdSchema });

function digestRecoveryBudget(value: string): string {
	return createHmac("sha256", config.authSecret).update(value).digest("hex");
}

function rethrowVerificationError(error: unknown): never {
	if (error instanceof EmailVerificationRateLimitedError) {
		throw new ClientError(
			"Wait before requesting another verification email.",
			429,
		);
	}
	if (error instanceof EmailVerificationUnavailableError) {
		throw new ClientError("Email verification is unavailable right now.", 503);
	}
	if (
		error instanceof EmailVerificationError ||
		error instanceof EmailInUseError
	) {
		throw new ClientError("This email address cannot be verified.", 400);
	}
	throw error;
}

/** Report whether this instance can send email, without saying why it cannot. */
export const getEmailDeliveryAvailableFn = createServerFn({ method: "POST" })
	.middleware([authenticated()])
	.handler(async () => ({
		available: await isEmailDeliveryAvailable(),
	}));

/**
 * Start a pending account-email change without replacing the current address.
 *
 * This replaces Better Auth's `/change-email`, whose links are stateless JWTs
 * that can't be single use or superseded.
 */
export const requestAccountEmailChangeFn = createServerFn({ method: "POST" })
	.middleware([recentlyAuthenticated(PROTECTED_OPERATIONS.accountEmailChange)])
	.validator(emailChallengeSchema)
	.handler(async ({ context, data }) => {
		try {
			return await beginEmailVerification(db, {
				userId: context.principal.userId,
				email: data.email,
				deliveryAvailable: await isEmailDeliveryAvailable(),
				keyring,
				getVerificationUrl,
			});
		} catch (error) {
			rethrowVerificationError(error);
		}
	});

/** Verify a current email address using a mailbox bearer link. */
export const verifyCurrentEmailFn = createServerFn({ method: "POST" })
	.middleware([open()])
	.validator(emailTokenSchema)
	.handler(async ({ data }) => {
		try {
			await completeEmailVerification(db, data.token, "current");
			return { status: "verified" as const };
		} catch (error) {
			if (
				error instanceof SetupCredentialError ||
				error instanceof EmailInUseError
			) {
				return { status: "unusable" as const };
			}
			throw error;
		}
	});

/** Inspect a verification link without exposing an address or user. */
export const inspectEmailVerificationFn = createServerFn({ method: "POST" })
	.middleware([open()])
	.validator(emailTokenSchema)
	.handler(async ({ data }) => ({
		status: await inspectEmailVerificationLink(db, data.token),
	}));

/** Complete a pending address change for the current authenticated account. */
export const completeAccountEmailChangeFn = createServerFn({ method: "POST" })
	.middleware([authenticated()])
	.validator(emailTokenSchema)
	.handler(async ({ context, data }) => {
		try {
			await completeEmailVerification(
				db,
				data.token,
				"change",
				context.principal.userId,
			);
			return { status: "verified" as const };
		} catch (error) {
			if (error instanceof EmailChangeAccountMismatchError) {
				return { status: "wrong_account" as const };
			}
			if (
				error instanceof SetupCredentialError ||
				error instanceof EmailInUseError
			) {
				return { status: "unusable" as const };
			}
			throw error;
		}
	});

/**
 * Acknowledge every public recovery request identically.
 *
 * This replaces Better Auth's `/request-password-reset`. That endpoint keeps
 * its token outside `setup_tokens`, so the outbox can't drop mail for a dead
 * link. It also gives a credential to an unmigrated account and has no
 * administrator or copy-only path.
 */
export const requestPasswordRecoveryFn = createServerFn({ method: "POST" })
	.middleware([open()])
	.validator(recoveryRequestSchema)
	.handler(async ({ data }) => {
		const username = normalizeUsername(data.username);
		const requesterDigest = digestRecoveryBudget(`requester:${getClientIp()}`);
		const targetDigest = digestRecoveryBudget(`target:${username}`);
		const [allowed, deliveryAvailable] = await Promise.all([
			checkRecoveryRequestBudget(db, requesterDigest, targetDigest),
			isEmailDeliveryAvailable(),
		]);
		if (allowed && deliveryAvailable) {
			const userId = await getSelfServiceRecoveryTarget(db, username);
			if (userId !== null) {
				try {
					await issueRecoveryLink(db, {
						userId,
						purpose: "password_recovery",
						deliveryAvailable: true,
						keyring,
						getRecoveryUrl: (token) =>
							getPublicLink("/recover", {
								token,
								purpose: "password_recovery",
							}),
					});
				} catch (error) {
					if (
						!(error instanceof RecoveryNotEligibleError) &&
						!(error instanceof RecoveryDeliveryUnavailableError) &&
						!(error instanceof RecoveryRecentlyIssuedError)
					) {
						throw error;
					}
				}
			}
		}
		return { status: "accepted" as const };
	});

/** Change a password by a purpose-bound recovery bearer token. */
export const completePasswordRecoveryFn = createServerFn({ method: "POST" })
	.middleware([open()])
	.validator(recoveryCompletionSchema)
	.handler(async ({ data }) => {
		try {
			await checkConfiguredPasswordLength(db, data.password);
			const { emailVerificationCancelled } = await completePasswordRecovery(
				db,
				data.token,
				data.purpose,
				data.password,
			);
			return {
				status: "password_changed" as const,
				next: "login" as const,
				emailVerificationCancelled,
			};
		} catch (error) {
			if (error instanceof PasswordTooShortError) {
				throw new ClientError(error.message, 400);
			}
			if (error instanceof RecoveryPasswordReuseError) {
				throw new ClientError("Choose a different password.", 400);
			}
			if (error instanceof SetupCredentialError) {
				return { status: "unusable" as const };
			}
			throw error;
		}
	});

/** Inspect a recovery link without exposing account state. */
export const inspectPasswordRecoveryFn = createServerFn({ method: "POST" })
	.middleware([open()])
	.validator(recoveryTokenSchema)
	.handler(async ({ data }) => ({
		status: await inspectRecoveryLink(db, data.token, data.purpose),
	}));

/**
 * Issue a one-time administrator recovery link for an eligible user.
 *
 * The URL is returned only when it can't be emailed. An emailed link stays in
 * the user's mailbox, so an administrator can't use it to set the user's
 * password without the user knowing.
 */
export const issueAdministratorRecoveryFn = createServerFn({ method: "POST" })
	.middleware([
		adminRole("users"),
		recentlyAuthenticated(PROTECTED_OPERATIONS.recoveryLinkIssue),
	])
	.validator(userIdSchema)
	.handler(async ({ context, data }) => {
		const [target] = await db
			.select({ administratorRole: users.administratorRole })
			.from(users)
			.where(eq(users.id, data.userId))
			.limit(1);
		if (target?.administratorRole) {
			await requireAdminRole(context.principal, "full");
		}
		const deliveryAvailable = await isEmailDeliveryAvailable();
		try {
			const issued = await issueRecoveryLink(db, {
				userId: data.userId,
				purpose: "administrator_recovery",
				issuerUserId: context.principal.userId,
				deliveryAvailable,
				keyring,
				getRecoveryUrl: (token) =>
					getPublicLink("/recover", {
						token,
						purpose: "administrator_recovery",
					}),
			});
			if (issued.delivery === "queued") {
				return { delivery: "queued" as const, expiresAt: issued.expiresAt };
			}
			return {
				delivery: "copy_only" as const,
				expiresAt: issued.expiresAt,
				url: getPublicLink("/recover", {
					token: issued.token,
					purpose: "administrator_recovery",
				}),
			};
		} catch (error) {
			if (error instanceof RecoveryNotEligibleError) {
				throw new ClientError(
					"A recovery link cannot be issued for this user.",
					400,
				);
			}
			throw error;
		}
	});

/** Revoke every outstanding administrator recovery URL for a user. */
export const revokeAdministratorRecoveryFn = createServerFn({ method: "POST" })
	.middleware([
		adminRole("users"),
		recentlyAuthenticated(PROTECTED_OPERATIONS.recoveryLinkIssue),
	])
	.validator(userIdSchema)
	.handler(async ({ context, data }) => {
		const [target] = await db
			.select({ administratorRole: users.administratorRole })
			.from(users)
			.where(eq(users.id, data.userId))
			.limit(1);
		if (target?.administratorRole) {
			await requireAdminRole(context.principal, "full");
		}
		await revokeAdministratorRecoveryLinks(db, data.userId);
		return null;
	});
