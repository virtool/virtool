import { canAuthenticateWith, normalizeUsername } from "@virtool/contracts";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { Keyring } from "../crypto/keyring";
import type { Db, DbOrTx } from "../db/pg";
import { authAccounts, authSessions } from "../db/schema/auth";
import { emailOutbox } from "../db/schema/emailOutbox";
import { setupSessions, setupTokens } from "../db/schema/setup";
import { users } from "../db/schema/users";
import { enqueueLinkEmail } from "../email/outbox";
import { EMAIL_DELIVERY_DEADLINE_SECONDS } from "../email/retry";
import { AppError } from "../errors";
import { emit } from "../events/emit";
import { CREDENTIAL_PROVIDER_ID } from "./identity";
import { hashPassword, verifyPassword } from "./password";
import { queuePasswordChangedEmail } from "./securityEmail";
import {
	consumeSetupToken,
	invalidateUserSetupTokens,
	issueSetupTokenInTransaction,
	lockUserSetupCredentials,
	SetupCredentialError,
} from "./setup";
import { hashToken } from "./tokens";

const RECOVERY_LIFETIME_MS = 60 * 60 * 1000;
const EMAILED_RECOVERY_LIFETIME_MS =
	(EMAIL_DELIVERY_DEADLINE_SECONDS + 60 * 60) * 1000;
const SELF_SERVICE_REISSUE_DELAY_SECONDS = 60 * 60;

/** A recovery link cannot be issued for the requested account. */
export class RecoveryNotEligibleError extends AppError {}

/** A recent self-service recovery link is still live for the account. */
export class RecoveryRecentlyIssuedError extends AppError {}

/** The replacement password matches the current credential. */
export class RecoveryPasswordReuseError extends AppError {}

/** The requested public recovery message cannot be queued. */
export class RecoveryDeliveryUnavailableError extends AppError {}

/** The authority a recovery link carries. */
export type RecoveryPurpose = "password_recovery" | "administrator_recovery";

/** Inputs for issuing a purpose-bound password recovery link. */
export type IssueRecoveryLinkInput = {
	userId: number;
	purpose: RecoveryPurpose;
	issuerUserId?: number;
	deliveryAvailable: boolean;
	getRecoveryUrl: (token: string) => string;
	keyring: Keyring;
};

/** An administrator's one-time link and bounded delivery result. */
export type IssuedRecoveryLink = {
	token: string;
	expiresAt: Date;
	delivery: "queued" | "copy_only";
};

/** Inspect a bearer link without returning account details. */
export async function inspectRecoveryLink(
	db: Db,
	token: string,
	purpose: RecoveryPurpose,
): Promise<"usable" | "unusable"> {
	const [row] = await db
		.select({
			active: users.active,
			authMigratedAt: users.authMigratedAt,
			emailVerified: users.emailVerified,
			lifecycleState: users.lifecycleState,
		})
		.from(setupTokens)
		.innerJoin(users, eq(users.id, setupTokens.userId))
		.where(
			and(
				eq(setupTokens.tokenHash, hashToken(token)),
				eq(setupTokens.purpose, purpose),
				isNull(setupTokens.consumedAt),
				isNull(setupTokens.supersededAt),
				sql`${setupTokens.expiresAt} > timezone('utc', clock_timestamp())`,
			),
		)
		.limit(1);
	return row?.active &&
		(row.authMigratedAt || purpose === "administrator_recovery") &&
		row.lifecycleState === "normal" &&
		(purpose !== "password_recovery" || row.emailVerified)
		? "usable"
		: "unusable";
}

async function getCredential(
	db: DbOrTx,
	userId: number,
): Promise<{ password: string | null } | undefined> {
	const [credential] = await db
		.select({ password: authAccounts.password })
		.from(authAccounts)
		.where(
			and(
				eq(authAccounts.userId, userId),
				eq(authAccounts.providerId, CREDENTIAL_PROVIDER_ID),
			),
		)
		.limit(1);
	return credential;
}

/**
 * Report whether the user holds a recent live self-service link.
 *
 * A link whose email failed doesn't count, because the user never received it.
 */
async function hasRecentSelfServiceLink(
	db: DbOrTx,
	userId: number,
): Promise<boolean> {
	const [recent] = await db
		.select({ id: setupTokens.id })
		.from(setupTokens)
		.leftJoin(emailOutbox, eq(emailOutbox.setup_token_id, setupTokens.id))
		.where(
			and(
				eq(setupTokens.userId, userId),
				eq(setupTokens.purpose, "password_recovery"),
				isNull(setupTokens.consumedAt),
				isNull(setupTokens.supersededAt),
				sql`${setupTokens.expiresAt} > timezone('utc', clock_timestamp())`,
				sql`${setupTokens.createdAt} > timezone('utc', clock_timestamp()) - make_interval(secs => ${SELF_SERVICE_REISSUE_DELAY_SECONDS})`,
				sql`${emailOutbox.status} is distinct from 'failed'`,
			),
		)
		.limit(1);
	return recent !== undefined;
}

/**
 * Issue a recovery link, optionally queuing mail in the same transaction.
 *
 * Issuing supersedes the user's earlier links, and the outbox drops mail for a
 * superseded link. A public request therefore leaves a recent link in place, so
 * anyone who knows a username can't invalidate the link its owner is waiting for.
 */
export async function issueRecoveryLink(
	db: Db,
	input: IssueRecoveryLinkInput,
): Promise<IssuedRecoveryLink> {
	return db.transaction(async (tx) => {
		await lockUserSetupCredentials(tx, input.userId);
		const [user] = await tx
			.select({
				active: users.active,
				authMigratedAt: users.authMigratedAt,
				email: users.email,
				emailVerified: users.emailVerified,
				username: users.username,
				administratorRole: users.administratorRole,
				kind: users.kind,
				lifecycleState: users.lifecycleState,
			})
			.from(users)
			.where(eq(users.id, input.userId))
			.for("update")
			.limit(1);
		if (
			!user?.active ||
			user.lifecycleState !== "normal" ||
			user.username === null ||
			!canAuthenticateWith(user.kind, "sign_in")
		) {
			throw new RecoveryNotEligibleError();
		}
		// An unmigrated account has no email to recover through, so only an
		// administrator's link reaches it. The link replaces the legacy password,
		// and the next sign-in opens email remediation.
		if (user.authMigratedAt !== null) {
			if ((await getCredential(tx, input.userId)) === undefined) {
				throw new RecoveryNotEligibleError();
			}
		} else if (input.purpose !== "administrator_recovery") {
			throw new RecoveryNotEligibleError();
		}
		if (
			input.purpose === "administrator_recovery" &&
			user.administratorRole !== null &&
			input.issuerUserId !== undefined
		) {
			const [issuer] = await tx
				.select({ administratorRole: users.administratorRole })
				.from(users)
				.where(eq(users.id, input.issuerUserId))
				.limit(1);
			if (issuer?.administratorRole !== "full") {
				throw new RecoveryNotEligibleError();
			}
		}
		const canEmail =
			input.deliveryAvailable && user.emailVerified && user.email !== "";
		if (input.purpose === "password_recovery" && !canEmail) {
			throw new RecoveryNotEligibleError();
		}
		if (
			input.purpose === "password_recovery" &&
			(await hasRecentSelfServiceLink(tx, input.userId))
		) {
			throw new RecoveryRecentlyIssuedError();
		}
		const issued = await issueSetupTokenInTransaction(tx, {
			userId: input.userId,
			purpose: input.purpose,
			lifetimeMs: canEmail
				? EMAILED_RECOVERY_LIFETIME_MS
				: RECOVERY_LIFETIME_MS,
		});
		if (!canEmail) {
			return {
				token: issued.token,
				expiresAt: issued.expiresAt,
				delivery: "copy_only" as const,
			};
		}
		const queued = await enqueueLinkEmail(tx, input.keyring, {
			idempotencyKey: `${input.purpose}/${input.userId}/${issued.tokenId}`,
			recipient: user.email,
			setupTokenId: issued.tokenId,
			template: {
				type: "password_recovery",
				username: user.username,
				recoveryUrl: input.getRecoveryUrl(issued.token),
				expiresInHours: EMAILED_RECOVERY_LIFETIME_MS / (60 * 60 * 1000),
			},
		});
		if (queued.status !== "queued") {
			if (input.purpose === "password_recovery") {
				throw new RecoveryDeliveryUnavailableError();
			}
			return {
				token: issued.token,
				expiresAt: issued.expiresAt,
				delivery: "copy_only" as const,
			};
		}
		return {
			token: issued.token,
			expiresAt: issued.expiresAt,
			delivery: "queued" as const,
		};
	});
}

/** Resolve a username to an eligible verified-email recovery target. */
export async function getSelfServiceRecoveryTarget(
	db: Db,
	username: string,
): Promise<number | null> {
	const [row] = await db
		.select({ id: users.id })
		.from(users)
		.innerJoin(authAccounts, eq(authAccounts.userId, users.id))
		.where(
			and(
				eq(users.username, normalizeUsername(username)),
				eq(users.active, true),
				eq(users.lifecycleState, "normal"),
				eq(users.emailVerified, true),
				sql`${users.authMigratedAt} is not null`,
				eq(authAccounts.providerId, CREDENTIAL_PROVIDER_ID),
			),
		)
		.limit(1);
	return row?.id ?? null;
}

/** Revoke outstanding administrator recovery links for one account. */
export async function revokeAdministratorRecoveryLinks(
	db: Db,
	userId: number,
): Promise<void> {
	await db.transaction(async (tx) => {
		await lockUserSetupCredentials(tx, userId);
		await tx
			.update(setupTokens)
			.set({ supersededAt: sql`timezone('utc', now())` })
			.where(
				and(
					eq(setupTokens.userId, userId),
					eq(setupTokens.purpose, "administrator_recovery"),
					sql`${setupTokens.consumedAt} is null and ${setupTokens.supersededAt} is null`,
				),
			);
	});
}

/** The account a recovery changed, and what the change cancelled. */
export type CompletedPasswordRecovery = {
	userId: number;
	/** Whether the change cancelled a live email verification link. */
	emailVerificationCancelled: boolean;
};

async function hasLiveEmailVerification(
	db: DbOrTx,
	userId: number,
): Promise<boolean> {
	const [live] = await db
		.select({ id: setupTokens.id })
		.from(setupTokens)
		.where(
			and(
				eq(setupTokens.userId, userId),
				eq(setupTokens.purpose, "email_verification"),
				isNull(setupTokens.consumedAt),
				isNull(setupTokens.supersededAt),
				sql`${setupTokens.expiresAt} > timezone('utc', clock_timestamp())`,
			),
		)
		.limit(1);
	return live !== undefined;
}

/**
 * Change a password and revoke all browser and setup authority atomically.
 *
 * The result can name a cancelled email verification because the caller holds
 * a recovery link, which already proves control of the account.
 */
export async function completePasswordRecovery(
	db: Db,
	token: string,
	purpose: RecoveryPurpose,
	password: string,
): Promise<CompletedPasswordRecovery> {
	if ((await inspectRecoveryLink(db, token, purpose)) === "unusable") {
		throw new SetupCredentialError();
	}
	const hashed = await hashPassword(password);
	const completed = await db.transaction(async (tx) => {
		const [target] = await tx
			.select({ userId: setupTokens.userId })
			.from(setupTokens)
			.where(
				and(
					eq(setupTokens.tokenHash, hashToken(token)),
					eq(setupTokens.purpose, purpose),
				),
			)
			.limit(1);
		if (!target) {
			throw new SetupCredentialError();
		}
		await lockUserSetupCredentials(tx, target.userId);
		const consumed = await consumeSetupToken(tx, token, purpose);
		const [user] = await tx
			.select({
				active: users.active,
				authMigratedAt: users.authMigratedAt,
				emailVerified: users.emailVerified,
				lifecycleState: users.lifecycleState,
				password: users.password,
			})
			.from(users)
			.where(eq(users.id, consumed.userId))
			.for("update")
			.limit(1);
		if (!user) {
			throw new SetupCredentialError();
		}
		const migrated = user.authMigratedAt !== null;
		const credential = migrated
			? await getCredential(tx, consumed.userId)
			: undefined;
		const current = migrated
			? credential?.password && Buffer.from(credential.password, "utf8")
			: user.password;
		if (
			!user.active ||
			user.lifecycleState !== "normal" ||
			(purpose === "password_recovery" && !user.emailVerified) ||
			(migrated ? !current : purpose !== "administrator_recovery")
		) {
			throw new SetupCredentialError();
		}
		if (current && (await verifyPassword(password, current))) {
			throw new RecoveryPasswordReuseError();
		}
		if (migrated) {
			await tx
				.update(authAccounts)
				.set({ password: hashed.toString("utf8"), updatedAt: new Date() })
				.where(
					and(
						eq(authAccounts.userId, consumed.userId),
						eq(authAccounts.providerId, CREDENTIAL_PROVIDER_ID),
					),
				);
		}
		await tx
			.update(users)
			.set({
				accessRevokedAt: null,
				password: hashed,
				passwordChangeRequired: false,
				lastPasswordChange: new Date(),
			})
			.where(eq(users.id, consumed.userId));
		await tx
			.delete(authSessions)
			.where(eq(authSessions.userId, consumed.userId));
		await tx
			.delete(setupSessions)
			.where(eq(setupSessions.userId, consumed.userId));
		const emailVerificationCancelled = await hasLiveEmailVerification(
			tx,
			consumed.userId,
		);
		await invalidateUserSetupTokens(tx, consumed.userId);
		await queuePasswordChangedEmail(tx, consumed.userId);
		return { userId: consumed.userId, emailVerificationCancelled };
	});
	await emit("users", completed.userId, "update");
	return completed;
}
