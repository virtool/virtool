import { randomBytes } from "node:crypto";
import {
	type AccountSetupInspection,
	EMAIL_REMEDIATION_RESEND_DELAY_SECONDS,
	EMAIL_REMEDIATION_TOKEN_LIFETIME_HOURS,
	type EmailRemediationState,
	getUserOperationRefusal,
	isReservedUsername,
	isValidEmail,
	isValidUsername,
	normalizeEmail,
	normalizeUsername,
	type User,
} from "@virtool/contracts";
import { and, eq, isNull, like, notLike, or, sql } from "drizzle-orm";
import type { Keyring } from "../crypto/keyring";
import { isUniqueViolation } from "../db/errors";
import type { Db, DbOrTx } from "../db/pg";
import { apiKeys } from "../db/schema/apiKeys";
import {
	authAccounts,
	authPasskeys,
	authSessions,
	authTwoFactors,
	authVerifications,
} from "../db/schema/auth";
import { emailOutbox } from "../db/schema/emailOutbox";
import { setupSessions, setupTokens } from "../db/schema/setup";
import { users } from "../db/schema/users";
import { nowUtc } from "../db/time";
import { enqueueLinkEmail } from "../email/outbox";
import { AppError } from "../errors";
import { emit } from "../events/emit";
import { assertFullAdministratorRemains } from "../users/administrators";
import { getUser, PendingAccountError, UserNotFoundError } from "../users/data";
import { humanPrincipalFilter } from "../users/principals";
import { claimEmail, EmailInUseError } from "./email";
import { queueEmailVerificationInTransaction } from "./emailVerification";
import { CREDENTIAL_PROVIDER_ID } from "./identity";
import { hashPassword } from "./password";
import {
	consumeSetupToken,
	invalidateUserSetupSessions,
	invalidateUserSetupTokens,
	issueSetupTokenInTransaction,
	lockUserSetupCredentials,
	SetupCredentialError,
	supersedeSetupTokens,
} from "./setup";
import { hashToken } from "./tokens";

/** Thrown when a completion is aimed at an account that is not eligible. */
export class SetupNotEligibleError extends AppError {}

/** Thrown when a chosen account username is already in use. */
export class AccountSetupUsernameInUseError extends AppError {}

export { EmailInUseError } from "./email";

/** Thrown when a remediation message is requested before the resend window. */
export class EmailRemediationRateLimitedError extends AppError {}

/** Thrown when a user has no TOTP enrollment to act on. */
export class TotpNotEnrolledError extends AppError {}

/** Thrown when an issuer lacks the role to revoke an administrator's access. */
export class AccessRevocationForbiddenError extends AppError {}

/**
 * Give a user the Better Auth credential identity that lets the interactive
 * endpoints authenticate them.
 *
 * Three things together make an identity: the `auth_accounts` row holding the
 * password, the `username` the `username` plugin matches a sign-in against,
 * and `auth_migrated_at`, which admits the address to the normalized
 * uniqueness index. The caller writes the username; the rest is established
 * here, in its transaction.
 *
 * `onConflictDoNothing` rather than an insert: a completion retried after its
 * transaction already committed must not mint a second identity, and the
 * `(provider_id, account_id)` constraint is what it lands on.
 */
async function establishAuthIdentity(
	tx: DbOrTx,
	userId: number,
	passwordHash: string,
): Promise<void> {
	const now = new Date();

	const inserted = await tx
		.insert(authAccounts)
		.values({
			accountId: String(userId),
			providerId: CREDENTIAL_PROVIDER_ID,
			userId,
			password: passwordHash,
			createdAt: now,
			updatedAt: now,
		})
		.onConflictDoNothing({
			target: [authAccounts.providerId, authAccounts.accountId],
		})
		.returning({ id: authAccounts.id });

	if (inserted.length === 0) {
		const [existing] = await tx
			.select({
				userId: authAccounts.userId,
				password: authAccounts.password,
			})
			.from(authAccounts)
			.where(
				and(
					eq(authAccounts.providerId, CREDENTIAL_PROVIDER_ID),
					eq(authAccounts.accountId, String(userId)),
				),
			)
			.limit(1);

		if (existing?.userId !== userId) {
			throw new SetupCredentialError();
		}
		if (existing.password === null) {
			await tx
				.update(authAccounts)
				.set({ password: passwordHash, updatedAt: now })
				.where(
					and(
						eq(authAccounts.userId, userId),
						eq(authAccounts.providerId, CREDENTIAL_PROVIDER_ID),
						isNull(authAccounts.password),
					),
				);
		} else if (existing.password !== passwordHash) {
			throw new SetupCredentialError();
		}
	}

	await tx
		.update(users)
		.set({
			authMigratedAt: sql`coalesce(${users.authMigratedAt}, timezone('utc', now()))`,
		})
		.where(eq(users.id, userId));
}

/** What {@link completeAccountSetup} accepts. */
export type CompleteAccountSetupInput = {
	/** The plaintext setup token from the invitation or bootstrap link. */
	token: string;
	/** The password the holder chose. Never one an administrator picked. */
	password: string;
	/** The username the invitation holder chose, in any case. */
	username: string;
	/** Whether mailbox verification mail can be queued for a copied link. */
	deliveryAvailable?: boolean;
	/** Build a public verification URL if copied-link acceptance needs one. */
	getVerificationUrl?: (token: string) => string;
	/** Encrypts the verification link in the queued mail. */
	keyring: Keyring;
};

/** A completed pending-account transition and its follow-up requirement. */
export type CompletedAccountSetup = {
	user: User;
	emailVerificationRequired: boolean;
};

/**
 * Turn a pending account into a usable one, authorized by an
 * `account_completion` setup token.
 *
 * Everything happens in one transaction: the token is spent, the address is
 * claimed, the credential is written on both sides of the migration, the
 * account leaves `pending`, and every setup credential the user holds is
 * revoked. A failure anywhere rolls the whole transition back, so a spent
 * token never outlives the account change it paid for.
 *
 * The password is written twice on purpose. `users.password` stays part of
 * Virtool's account and password-change transactions, and Better Auth verifies
 * `auth_accounts.password`. Both hold the same hash, because
 * `@virtool/data/auth/password` is the one place the algorithm is stated and
 * Better Auth is configured to use it.
 *
 * No session is minted here. Which session a completed holder gets is the
 * calling flow's decision, and the web app owns cookies.
 */
export async function completeAccountSetup(
	db: Db,
	{
		token,
		password,
		username: requestedUsername,
		deliveryAvailable = false,
		getVerificationUrl = () => "",
		keyring,
	}: CompleteAccountSetupInput,
): Promise<CompletedAccountSetup> {
	const [preflight] = await db
		.select({ id: setupTokens.id })
		.from(setupTokens)
		.where(
			and(
				eq(setupTokens.tokenHash, hashToken(token)),
				eq(setupTokens.purpose, "account_completion"),
				isNull(setupTokens.consumedAt),
				isNull(setupTokens.supersededAt),
				sql`${setupTokens.expiresAt} > ${nowUtc()}`,
			),
		)
		.limit(1);
	if (!preflight) {
		throw new SetupCredentialError();
	}

	// Hashing is CPU-bound and slow by design, so it happens before the
	// transaction opens rather than holding one idle for the duration.
	const hashed = await hashPassword(password);

	const completed = await db
		.transaction(async (tx) => {
			const [target] = await tx
				.select({ userId: setupTokens.userId })
				.from(setupTokens)
				.where(
					and(
						eq(setupTokens.tokenHash, hashToken(token)),
						eq(setupTokens.purpose, "account_completion"),
					),
				)
				.limit(1);
			if (!target) {
				throw new SetupCredentialError();
			}
			await lockUserSetupCredentials(tx, target.userId);
			const consumed = await consumeSetupToken(tx, token, "account_completion");

			const [row] = await tx
				.select({
					active: users.active,
					email: users.email,
					lifecycleState: users.lifecycleState,
				})
				.from(users)
				.where(eq(users.id, consumed.userId))
				.limit(1);

			if (!row) {
				throw new SetupCredentialError();
			}

			if (
				!row.active ||
				row.lifecycleState !== "pending" ||
				!consumed.candidateEmail
			) {
				throw new SetupNotEligibleError();
			}
			const username = normalizeUsername(requestedUsername);
			if (!isValidUsername(username) || isReservedUsername(username)) {
				throw new SetupNotEligibleError();
			}
			const [conflict] = await tx
				.select({ id: users.id })
				.from(users)
				.where(
					and(
						eq(users.username, username),
						sql`${users.id} <> ${consumed.userId}`,
					),
				)
				.limit(1);
			if (conflict) {
				throw new AccountSetupUsernameInUseError();
			}

			const email = normalizeEmail(consumed.candidateEmail);
			if (email !== normalizeEmail(row.email)) {
				throw new SetupNotEligibleError();
			}
			const verified = consumed.delivery === "queued";
			await claimEmail(tx, consumed.userId, email, {
				mailboxVerified: verified,
			});

			await tx
				.update(users)
				.set({
					username,
					password: hashed,
					email,
					emailVerified: verified,
					lastPasswordChange: new Date(),
					lifecycleState: "normal",
				})
				.where(eq(users.id, consumed.userId));

			await establishAuthIdentity(tx, consumed.userId, hashed.toString("utf8"));

			// The token just spent is gone, but a second outstanding link for the
			// same purpose would still work. Completion has to close every door it
			// opened, not just the one it came through.
			await tx
				.update(setupTokens)
				.set({ supersededAt: sql`${nowUtc()}` })
				.where(
					and(
						eq(setupTokens.userId, consumed.userId),
						isNull(setupTokens.consumedAt),
						isNull(setupTokens.supersededAt),
					),
				);
			await invalidateUserSetupSessions(tx, consumed.userId);
			await tx
				.delete(authSessions)
				.where(eq(authSessions.userId, consumed.userId));

			let emailVerificationRequired = false;
			if (!verified && deliveryAvailable) {
				const verification = await queueEmailVerificationInTransaction(tx, {
					userId: consumed.userId,
					candidateEmail: email,
					sourceEmail: email,
					username,
					getVerificationUrl,
					keyring,
				});
				emailVerificationRequired = verification.queued;
			}

			return { userId: consumed.userId, emailVerificationRequired };
		})
		.catch((error: unknown) => {
			if (isUniqueViolation(error, ["users_username_key"])) {
				throw new AccountSetupUsernameInUseError();
			}
			throw error;
		});

	// An administrator watching the user list sees the account leave pending.
	await emit("users", completed.userId, "update");

	const user = await getUser(db, completed.userId);
	return {
		user,
		emailVerificationRequired: completed.emailVerificationRequired,
	};
}

/** Inspect a usable invitation without revealing why any other token failed. */
export async function inspectAccountSetup(
	db: Db,
	token: string,
): Promise<AccountSetupInspection> {
	const [row] = await db
		.select({
			active: users.active,
			email: users.email,
			expiresAt: setupTokens.expiresAt,
			lifecycleState: users.lifecycleState,
		})
		.from(setupTokens)
		.innerJoin(users, eq(users.id, setupTokens.userId))
		.where(
			and(
				eq(setupTokens.tokenHash, hashToken(token)),
				eq(setupTokens.purpose, "account_completion"),
				isNull(setupTokens.consumedAt),
				isNull(setupTokens.supersededAt),
				sql`${setupTokens.expiresAt} > ${nowUtc()}`,
			),
		)
		.limit(1);
	if (!row?.active || row.lifecycleState !== "pending") {
		return { status: "unusable" };
	}
	return {
		status: "valid",
		email: row.email,
		expiresAt: row.expiresAt,
	};
}

/** What {@link completeEmailRemediation} accepts. */
export type CompleteEmailRemediationInput = {
	/** The plaintext setup token from the remediation link. */
	token: string;
	/** The restricted setup user expected by an offline completion. */
	userId?: number;
	/** Whether a real mailbox challenge was completed. */
	verified: boolean;
};

/** What {@link prepareEmailRemediation} accepts. */
export type PrepareEmailRemediationInput = {
	/** The normalized address to stage for the restricted user. */
	email: string;
	/** The restricted setup principal staging its own address. */
	userId: number;
};

/** The staged identity facts needed to address a verification message. */
export type PreparedEmailRemediation = {
	email: string;
	username: string;
};

/** What {@link startEmailRemediation} accepts. */
export type StartEmailRemediationInput = PrepareEmailRemediationInput & {
	/** Whether this request may place a mailbox challenge in the outbox. */
	deliveryAvailable: boolean;
	/** Build the public mailbox-challenge URL around the new bearer token. */
	getVerificationUrl: (token: string) => string;
	/** Encrypts the mailbox-challenge link. */
	keyring: Keyring;
	/** The restricted browser session to keep alive for the challenge lifetime. */
	setupSessionId?: string;
};

/** Whether remediation now waits for mail or can finish under offline policy. */
export type EmailRemediationStart =
	{ status: "verification_required" } | { status: "offline"; token: string };

/** Read the staged address for an eligible restricted remediation holder. */
export async function getEmailRemediationState(
	db: Db,
	userId: number,
): Promise<EmailRemediationState> {
	const [row] = await db
		.select({
			active: users.active,
			authMigratedAt: users.authMigratedAt,
			emailVerified: users.emailVerified,
			lifecycleState: users.lifecycleState,
			password: users.password,
		})
		.from(users)
		.where(eq(users.id, userId))
		.limit(1);

	if (!row?.active || row.lifecycleState !== "normal") {
		throw new SetupNotEligibleError();
	}
	if (row.authMigratedAt !== null) {
		if (row.emailVerified) {
			return { status: "verified" };
		}
		throw new SetupNotEligibleError();
	}
	if (row.password === null) {
		throw new SetupNotEligibleError();
	}

	const [staged] = await db
		.select({
			id: setupTokens.id,
			email: setupTokens.candidateEmail,
			createdAt: setupTokens.createdAt,
			expiresAt: setupTokens.expiresAt,
			canResend: sql<boolean>`${setupTokens.createdAt} <= timezone('utc', clock_timestamp()) - make_interval(secs => ${EMAIL_REMEDIATION_RESEND_DELAY_SECONDS})`,
		})
		.from(setupTokens)
		.where(
			and(
				eq(setupTokens.userId, userId),
				eq(setupTokens.purpose, "email_remediation"),
				isNull(setupTokens.consumedAt),
				isNull(setupTokens.supersededAt),
				sql`${setupTokens.expiresAt} > timezone('utc', clock_timestamp())`,
			),
		)
		.limit(1);

	if (!staged?.email) {
		return { status: "input" };
	}

	const resendAt = new Date(
		staged.createdAt.getTime() + EMAIL_REMEDIATION_RESEND_DELAY_SECONDS * 1000,
	);
	const [delivery] = await db
		.select({ status: emailOutbox.status })
		.from(emailOutbox)
		.where(
			eq(
				emailOutbox.idempotency_key,
				`email_remediation/${userId}/${staged.id}`,
			),
		)
		.limit(1);

	return {
		status: "pending",
		maskedEmail: maskEmail(staged.email),
		expiresAt: staged.expiresAt,
		resendAt,
		canResend: staged.canResend,
		deliveryFailed: delivery?.status === "failed",
	};
}

function maskEmail(email: string): string {
	const separator = email.lastIndexOf("@");
	if (separator <= 0) {
		return "***";
	}
	const local = email.slice(0, separator);
	const domain = email.slice(separator + 1);
	const visible =
		local.length > 2 ? `${local[0]}***${local.at(-1)}` : `${local[0]}***`;
	return `${visible}@${domain}`;
}

/**
 * Validate a candidate address for an eligible legacy identity.
 *
 * The candidate is only checked here. The setup token carries it until
 * completion so an abandoned mailbox challenge cannot reserve the address.
 */
export async function prepareEmailRemediation(
	db: Db,
	{ email, userId }: PrepareEmailRemediationInput,
): Promise<PreparedEmailRemediation> {
	return db.transaction((tx) =>
		prepareEmailRemediationInTransaction(tx, { email, userId }),
	);
}

async function prepareEmailRemediationInTransaction(
	tx: DbOrTx,
	{ email, userId }: PrepareEmailRemediationInput,
	mailboxVerified = false,
): Promise<PreparedEmailRemediation> {
	const normalized = normalizeEmail(email);

	if (!isValidEmail(normalized)) {
		throw new EmailInUseError();
	}

	await lockUserSetupCredentials(tx, userId);

	const [row] = await tx
		.select({
			active: users.active,
			authMigratedAt: users.authMigratedAt,
			lifecycleState: users.lifecycleState,
			password: users.password,
			username: users.username,
		})
		.from(users)
		.where(eq(users.id, userId))
		.for("update")
		.limit(1);

	if (
		!row?.active ||
		row.authMigratedAt !== null ||
		row.lifecycleState !== "normal" ||
		row.password === null ||
		row.username === null
	) {
		throw new SetupNotEligibleError();
	}

	await claimEmail(tx, userId, normalized, { mailboxVerified });

	return { email: normalized, username: row.username };
}

/** Atomically stage an address, replace its token, and enqueue its challenge. */
export async function startEmailRemediation(
	db: Db,
	input: StartEmailRemediationInput,
): Promise<EmailRemediationStart> {
	return db.transaction((tx) => startEmailRemediationInTransaction(tx, input));
}

async function startEmailRemediationInTransaction(
	tx: DbOrTx,
	{
		deliveryAvailable,
		email,
		getVerificationUrl,
		keyring,
		setupSessionId,
		userId,
	}: StartEmailRemediationInput,
): Promise<EmailRemediationStart> {
	const prepared = await prepareEmailRemediationInTransaction(
		tx,
		{ email, userId },
		deliveryAvailable,
	);
	const issued = await issueSetupTokenInTransaction(tx, {
		candidateEmail: prepared.email,
		lifetimeMs: EMAIL_REMEDIATION_TOKEN_LIFETIME_HOURS * 60 * 60 * 1000,
		purpose: "email_remediation",
		userId,
	});
	if (setupSessionId) {
		await tx
			.update(setupSessions)
			.set({ expiresAt: issued.expiresAt })
			.where(
				and(
					eq(setupSessions.sessionId, setupSessionId),
					eq(setupSessions.userId, userId),
					eq(setupSessions.purpose, "email_remediation"),
				),
			);
	}
	if (!deliveryAvailable) {
		return { status: "offline", token: issued.token };
	}
	const delivery = await enqueueLinkEmail(tx, keyring, {
		idempotencyKey: `email_remediation/${userId}/${issued.tokenId}`,
		recipient: prepared.email,
		setupTokenId: issued.tokenId,
		template: {
			type: "email_verification",
			username: prepared.username,
			verifyUrl: getVerificationUrl(issued.token),
			expiresInHours: EMAIL_REMEDIATION_TOKEN_LIFETIME_HOURS,
		},
	});

	return delivery.status === "queued"
		? { status: "verification_required" }
		: { status: "offline", token: issued.token };
}

/** Reissue the current remediation challenge after the resend interval. */
export async function resendEmailRemediation(
	db: Db,
	input: Omit<StartEmailRemediationInput, "email">,
): Promise<EmailRemediationStart> {
	return db.transaction(async (tx) => {
		await lockUserSetupCredentials(tx, input.userId);
		const [current] = await tx
			.select({
				canResend: sql<boolean>`${setupTokens.createdAt} <= timezone('utc', clock_timestamp()) - make_interval(secs => ${EMAIL_REMEDIATION_RESEND_DELAY_SECONDS})`,
				email: setupTokens.candidateEmail,
			})
			.from(setupTokens)
			.where(
				and(
					eq(setupTokens.userId, input.userId),
					eq(setupTokens.purpose, "email_remediation"),
					isNull(setupTokens.consumedAt),
					isNull(setupTokens.supersededAt),
					sql`${setupTokens.expiresAt} > timezone('utc', clock_timestamp())`,
				),
			)
			.limit(1);
		if (!current?.email) {
			throw new SetupCredentialError();
		}
		if (!current.canResend) {
			throw new EmailRemediationRateLimitedError();
		}
		return startEmailRemediationInTransaction(tx, {
			...input,
			email: current.email,
		});
	});
}

/** Return a restricted remediation holder to address entry. */
export async function changeEmailRemediation(
	db: Db,
	userId: number,
): Promise<void> {
	await db.transaction(async (tx) => {
		await lockUserSetupCredentials(tx, userId);
		await supersedeSetupTokens(tx, userId, "email_remediation");
	});
}

/** Revoke an outstanding remediation challenge and every restricted session. */
export async function cancelEmailRemediation(
	db: Db,
	userId: number,
): Promise<void> {
	await db.transaction(async (tx) => {
		await lockUserSetupCredentials(tx, userId);
		await supersedeSetupTokens(tx, userId, "email_remediation");
		await invalidateUserSetupSessions(tx, userId);
	});
}

/**
 * Give an active legacy account a usable unique address and a Better Auth
 * identity, authorized by an `email_remediation` setup token.
 *
 * Bounded to an eligible account: `normal`, active, and still carrying the
 * legacy `users.password` hash this identity is derived from. A pending
 * account is not remediated — it has no credential to carry over — and an
 * account that already has an identity has nothing to remediate.
 *
 * The existing password hash moves across rather than being re-derived: the
 * holder is proving control of an address, not setting a new credential, and
 * asking them for their password again would make this a reset.
 *
 * Other completions revoke setup credentials at once. This one keeps the
 * restricted session until the initiating browser claims promotion, so a token
 * verified in another browser does not authenticate that browser.
 */
export async function completeEmailRemediation(
	db: Db,
	{ token, userId: expectedUserId, verified }: CompleteEmailRemediationInput,
): Promise<User> {
	const userId = await db.transaction(async (tx) => {
		const [credential] = await tx
			.select({ userId: setupTokens.userId })
			.from(setupTokens)
			.where(
				and(
					eq(setupTokens.tokenHash, hashToken(token)),
					eq(setupTokens.purpose, "email_remediation"),
				),
			)
			.limit(1);
		if (
			!credential ||
			(expectedUserId && credential.userId !== expectedUserId)
		) {
			throw new SetupCredentialError();
		}
		await lockUserSetupCredentials(tx, credential.userId);
		const consumed = await consumeSetupToken(tx, token, "email_remediation");
		if (!consumed.candidateEmail || !isValidEmail(consumed.candidateEmail)) {
			throw new SetupCredentialError();
		}

		const [row] = await tx
			.select({
				active: users.active,
				authMigratedAt: users.authMigratedAt,
				lifecycleState: users.lifecycleState,
				password: users.password,
			})
			.from(users)
			.where(eq(users.id, consumed.userId))
			.limit(1);

		if (!row) {
			throw new SetupCredentialError();
		}

		if (
			!row.active ||
			row.authMigratedAt !== null ||
			row.lifecycleState !== "normal" ||
			row.password === null
		) {
			throw new SetupNotEligibleError();
		}

		const normalized = normalizeEmail(consumed.candidateEmail);
		await claimEmail(tx, consumed.userId, normalized, {
			mailboxVerified: verified,
		});

		await tx
			.update(users)
			.set({ email: normalized, emailVerified: verified })
			.where(eq(users.id, consumed.userId));

		await establishAuthIdentity(
			tx,
			consumed.userId,
			row.password.toString("utf8"),
		);

		await supersedeSetupTokens(tx, consumed.userId, "email_remediation");
		await tx
			.delete(authSessions)
			.where(eq(authSessions.userId, consumed.userId));

		return consumed.userId;
	});

	await emit("users", userId, "update");

	return getUser(db, userId);
}

/** Outcome of public token verification, with the user id kept server-side. */
export type EmailRemediationTokenResult = {
	status:
		| "verified"
		| "already_verified"
		| "expired"
		| "superseded"
		| "unusable";
	userId?: number;
};

/** Verify a remediation bearer token without requiring a browser session. */
export async function verifyEmailRemediationToken(
	db: Db,
	token: string,
): Promise<EmailRemediationTokenResult> {
	try {
		const user = await completeEmailRemediation(db, { token, verified: true });
		return { status: "verified", userId: user.id };
	} catch (error) {
		if (
			!(error instanceof SetupCredentialError) &&
			!(error instanceof SetupNotEligibleError)
		) {
			throw error;
		}
	}

	const [row] = await db
		.select({
			active: users.active,
			candidateEmail: setupTokens.candidateEmail,
			consumedAt: setupTokens.consumedAt,
			email: users.email,
			emailVerified: users.emailVerified,
			expired: sql<boolean>`${setupTokens.expiresAt} <= timezone('utc', clock_timestamp())`,
			supersededAt: setupTokens.supersededAt,
			userId: setupTokens.userId,
		})
		.from(setupTokens)
		.innerJoin(users, eq(users.id, setupTokens.userId))
		.where(
			and(
				eq(setupTokens.tokenHash, hashToken(token)),
				eq(setupTokens.purpose, "email_remediation"),
			),
		)
		.limit(1);

	if (!row?.active) {
		return { status: "unusable" };
	}
	if (
		row.consumedAt &&
		row.emailVerified &&
		row.candidateEmail &&
		normalizeEmail(row.candidateEmail) === normalizeEmail(row.email)
	) {
		return { status: "already_verified", userId: row.userId };
	}
	if (row.supersededAt) {
		return { status: "superseded", userId: row.userId };
	}
	if (row.expired) {
		return { status: "expired", userId: row.userId };
	}
	return { status: "unusable" };
}

/** Confirm that a restricted holder's remediation completed elsewhere. */
export async function checkEmailRemediationComplete(
	db: Db,
	userId: number,
): Promise<void> {
	const [row] = await db
		.select({
			active: users.active,
			authMigratedAt: users.authMigratedAt,
			emailVerified: users.emailVerified,
		})
		.from(users)
		.where(eq(users.id, userId))
		.limit(1);
	if (!row?.active || !row.authMigratedAt || !row.emailVerified) {
		throw new SetupNotEligibleError();
	}
}

/** Claim the one restricted session that may be promoted after verification. */
export async function claimEmailRemediationPromotion(
	db: Db,
	userId: number,
	setupSessionId: string,
	requireVerified = true,
): Promise<boolean> {
	return db.transaction(async (tx) => {
		await lockUserSetupCredentials(tx, userId);
		const [row] = await tx
			.select({
				active: users.active,
				authMigratedAt: users.authMigratedAt,
				emailVerified: users.emailVerified,
			})
			.from(users)
			.where(eq(users.id, userId))
			.limit(1);
		if (
			!row?.active ||
			!row.authMigratedAt ||
			(requireVerified && !row.emailVerified)
		) {
			return false;
		}
		const claimed = await tx
			.delete(setupSessions)
			.where(
				and(
					eq(setupSessions.sessionId, setupSessionId),
					eq(setupSessions.userId, userId),
					eq(setupSessions.purpose, "email_remediation"),
				),
			)
			.returning({ id: setupSessions.id });
		if (claimed.length === 0) {
			return false;
		}
		await invalidateUserSetupSessions(tx, userId);
		return true;
	});
}

/**
 * Remove a user's TOTP enrollment and recovery codes, and end their sessions.
 *
 * The administrator path for a user who has lost their authenticator and their
 * recovery codes. The factor is deleted, never replaced, so no administrator
 * ever holds it. Deleting every session means the user signs in again, and
 * under the `required` MFA policy that sign-in is restricted to enrollment.
 *
 * Throws {@link UserNotFoundError} for an unknown user and
 * {@link TotpNotEnrolledError} for a user who has not confirmed an enrollment.
 * An abandoned enrollment does not lock a user out, because their next
 * enrollment replaces its unverified factor, so it is left alone.
 */
export async function resetUserTotp(db: Db, userId: number): Promise<User> {
	await db.transaction(async (tx) => {
		const [user] = await tx
			.select({ twoFactorEnabled: users.twoFactorEnabled })
			.from(users)
			.where(and(eq(users.id, userId), humanPrincipalFilter()))
			.for("update");

		if (!user) {
			throw new UserNotFoundError();
		}
		if (!user.twoFactorEnabled) {
			throw new TotpNotEnrolledError();
		}

		await Promise.all([
			tx.delete(authTwoFactors).where(eq(authTwoFactors.userId, userId)),
			tx
				.update(users)
				.set({ twoFactorEnabled: false })
				.where(eq(users.id, userId)),
			tx.delete(authSessions).where(eq(authSessions.userId, userId)),
		]);
	});

	await emit("users", userId, "update");

	return getUser(db, userId);
}

/**
 * Delete everything that lets someone act as a user except their password:
 * sessions, setup sessions and links, API keys, passkeys, TOTP, and trusted
 * devices.
 *
 * Call it in a transaction that holds the lock from
 * `lockUserSetupCredentials`. The caller decides what happens to the password.
 */
export async function deleteUserCredentials(
	tx: DbOrTx,
	userId: number,
): Promise<void> {
	await Promise.all([
		tx.delete(authSessions).where(eq(authSessions.userId, userId)),
		invalidateUserSetupSessions(tx, userId),
		invalidateUserSetupTokens(tx, userId),
		tx.delete(apiKeys).where(eq(apiKeys.userId, userId)),
		tx.delete(authPasskeys).where(eq(authPasskeys.userId, userId)),
		tx.delete(authTwoFactors).where(eq(authTwoFactors.userId, userId)),
		// Better Auth holds trusted devices and pending two-factor sign-ins here
		// with the user id as the value. Its attempt and OTP rows share the
		// `2fa-` prefix but hold a count or a code, which can equal a user id.
		tx
			.delete(authVerifications)
			.where(
				and(
					eq(authVerifications.value, String(userId)),
					or(
						like(authVerifications.identifier, "trust-device-%"),
						and(
							like(authVerifications.identifier, "2fa-%"),
							notLike(authVerifications.identifier, "2fa-attempts-%"),
							notLike(authVerifications.identifier, "2fa-otp-%"),
						),
					),
				),
			),
	]);
}

/**
 * Remove every credential and session a user holds, in one transaction.
 *
 * The administrator response to a compromised account. Afterward only an
 * administrator recovery link restores access, and the user then enrolls their
 * second factors again.
 *
 * The password becomes a hash of a secret nobody keeps, because a null password
 * makes an account ineligible for recovery. The address stops being verified
 * because an attacker may have changed it, and a verified address is what
 * self-service recovery and emailed administrator links trust. No notice is
 * mailed to that address for the same reason.
 *
 * `issuerUserId` is checked here as well as at the boundary, so a target
 * promoted to administrator after that check can't be revoked by an issuer
 * without the `full` role.
 *
 * A deactivated user is eligible, because their API keys and passkeys remain
 * until an administrator removes them. Throws {@link UserNotFoundError} for an
 * unknown user, {@link PendingAccountError} for an account that has not
 * completed setup, {@link AccessRevocationForbiddenError} for an issuer
 * who targets themselves or lacks the required role, and {@link LastFullAdministratorError} for the
 * last full administrator.
 */
export async function revokeUserAccess(
	db: Db,
	userId: number,
	issuerUserId: number,
): Promise<User> {
	// Hashing is CPU-bound and slow by design, so it happens before the
	// transaction opens rather than holding one idle for the duration.
	const hashed = await hashPassword(randomBytes(32).toString("base64url"));

	await db.transaction(async (tx) => {
		await lockUserSetupCredentials(tx, userId);
		await assertFullAdministratorRemains(tx, userId);

		const [user] = await tx
			.select({
				administratorRole: users.administratorRole,
				lifecycleState: users.lifecycleState,
			})
			.from(users)
			.where(and(eq(users.id, userId), humanPrincipalFilter()))
			.for("update");

		if (!user) {
			throw new UserNotFoundError();
		}
		if (user.lifecycleState === "pending") {
			throw new PendingAccountError();
		}

		const [issuer] = await tx
			.select({ administratorRole: users.administratorRole })
			.from(users)
			.where(eq(users.id, issuerUserId))
			.limit(1);
		const refusal = getUserOperationRefusal(
			{
				id: issuerUserId,
				administratorRole: issuer?.administratorRole ?? null,
			},
			{ id: userId, administratorRole: user.administratorRole },
			"access_revoke",
		);
		if (refusal) {
			throw new AccessRevocationForbiddenError();
		}

		await Promise.all([
			deleteUserCredentials(tx, userId),
			tx
				.update(authAccounts)
				.set({ password: hashed.toString("utf8"), updatedAt: new Date() })
				.where(
					and(
						eq(authAccounts.userId, userId),
						eq(authAccounts.providerId, CREDENTIAL_PROVIDER_ID),
					),
				),
			tx
				.update(users)
				.set({
					accessRevokedAt: new Date(),
					emailVerified: false,
					lastPasswordChange: new Date(),
					password: hashed,
					passwordChangeRequired: false,
					twoFactorEnabled: false,
				})
				.where(eq(users.id, userId)),
		]);
	});

	await emit("users", userId, "update");

	return getUser(db, userId);
}
