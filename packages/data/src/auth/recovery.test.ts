import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { keyring } from "../crypto/test/fixtures";

import type { Db } from "../db/pg";
import { apiKeys } from "../db/schema/apiKeys";
import { authAccounts, authSessions } from "../db/schema/auth";
import { emailOutbox } from "../db/schema/emailOutbox";
import { setupSessions, setupTokens } from "../db/schema/setup";
import { users } from "../db/schema/users";
import { createTestDatabase, type TestDatabase } from "../db/test/fixtures";
import { EMAIL_DELIVERY_DEADLINE_SECONDS } from "../email/retry";
import { seedSettings } from "../settings/test/fixtures";
import {
	changePassword,
	setAdministratorRole,
	updateUser,
} from "../users/data";
import {
	beginEmailVerification,
	completeEmailVerification,
	EmailChangeAccountMismatchError,
	EmailVerificationRateLimitedError,
	inspectEmailVerificationLink,
} from "./emailVerification";
import { hashPassword, isPasswordHash, verifyPassword } from "./password";
import {
	completePasswordRecovery,
	getSelfServiceRecoveryTarget,
	inspectRecoveryLink,
	issueRecoveryLink,
	RecoveryNotEligibleError,
	RecoveryPasswordReuseError,
	RecoveryRecentlyIssuedError,
} from "./recovery";
import { SetupCredentialError } from "./setup";
import { seedApiKey, seedSession, seedUser } from "./test/fixtures";

let database: TestDatabase;
let db: Db;

beforeEach(async () => {
	database ??= await createTestDatabase();
	db = database.db;
	await db.delete(emailOutbox);
	await db.delete(users);
	await seedSettings(db, { emailEnabled: true });
}, 60_000);

afterAll(async () => {
	await database?.drop();
});

async function seedMigratedUser(
	options: { username?: string; email?: string; emailVerified?: boolean } = {},
) {
	const password = await hashPassword("current-password-123");
	const userId = await seedUser(db, {
		username: options.username ?? "ada",
		email: options.email ?? "ada@example.com",
		password,
	});
	await db
		.update(users)
		.set({
			authMigratedAt: new Date(),
			emailVerified: options.emailVerified ?? true,
		})
		.where(eq(users.id, userId));
	const now = new Date();
	await db.insert(authAccounts).values({
		accountId: String(userId),
		providerId: "credential",
		userId,
		password: password.toString("utf8"),
		createdAt: now,
		updatedAt: now,
	});
	return userId;
}

describe("email verification", () => {
	it("recognizes a legacy mixed-case current address", async () => {
		const userId = await seedMigratedUser({
			email: "Ada@Example.com",
			emailVerified: false,
		});
		let token = "";
		await beginEmailVerification(db, {
			userId,
			email: "ada@example.com",
			deliveryAvailable: true,
			keyring,
			getVerificationUrl(value) {
				token = value;
				return `https://virtool.test/verify-email#token=${value}`;
			},
		});
		expect(await inspectEmailVerificationLink(db, token)).toBe("current");
		await completeEmailVerification(db, token, "current");
		const [user] = await db.select().from(users).where(eq(users.id, userId));
		expect(user?.email).toBe("ada@example.com");
		expect(user?.emailVerified).toBe(true);
	});

	it("keeps the current address until the new mailbox proves control", async () => {
		const userId = await seedMigratedUser();
		let link = "";
		const started = await beginEmailVerification(db, {
			userId,
			email: " New@Example.com ",
			deliveryAvailable: true,
			keyring,
			getVerificationUrl(token) {
				link = token;
				return `https://virtool.test/verify-email#token=${token}`;
			},
		});
		expect(started.status).toBe("queued");
		const [before] = await db.select().from(users).where(eq(users.id, userId));
		expect(before?.email).toBe("ada@example.com");
		expect(before?.emailVerified).toBe(true);
		const [message] = await db.select().from(emailOutbox);
		expect(message?.recipient).toBe("new@example.com");
		expect(await inspectEmailVerificationLink(db, link)).toBe("change");

		await completeEmailVerification(db, link, "change", userId);
		const [after] = await db.select().from(users).where(eq(users.id, userId));
		expect(after?.email).toBe("new@example.com");
		expect(after?.emailVerified).toBe(true);
		expect(await inspectEmailVerificationLink(db, link)).toBe("unusable");
		await expect(
			completeEmailVerification(db, link, "change", userId),
		).rejects.toBeInstanceOf(SetupCredentialError);
	});

	it("keeps a change link usable when another account opens it", async () => {
		const userId = await seedMigratedUser();
		const otherUserId = await seedMigratedUser({
			username: "grace",
			email: "grace@example.com",
		});
		let link = "";
		await beginEmailVerification(db, {
			userId,
			email: "new@example.com",
			deliveryAvailable: true,
			keyring,
			getVerificationUrl(token) {
				link = token;
				return `https://virtool.test/verify-email#token=${token}`;
			},
		});

		await expect(
			completeEmailVerification(db, link, "change", otherUserId),
		).rejects.toBeInstanceOf(EmailChangeAccountMismatchError);
		expect(await inspectEmailVerificationLink(db, link)).toBe("change");

		await completeEmailVerification(db, link, "change", userId);
		const [after] = await db.select().from(users).where(eq(users.id, userId));
		expect(after?.email).toBe("new@example.com");
	});

	it("rolls back a challenge when delivery is unavailable", async () => {
		const userId = await seedMigratedUser();
		await expect(
			beginEmailVerification(db, {
				userId,
				email: "new@example.com",
				deliveryAvailable: false,
				keyring,
				getVerificationUrl: () => "unused",
			}),
		).rejects.toThrow();
		expect(await db.select().from(setupTokens)).toHaveLength(0);
	});

	it("applies the resend window to repeated initial requests", async () => {
		const userId = await seedMigratedUser();
		const input = {
			userId,
			email: "new@example.com",
			deliveryAvailable: true,
			keyring,
			getVerificationUrl: (token: string) =>
				`https://virtool.test/verify-email#token=${token}`,
		};
		await beginEmailVerification(db, input);
		await expect(beginEmailVerification(db, input)).rejects.toBeInstanceOf(
			EmailVerificationRateLimitedError,
		);
		expect(await db.select().from(setupTokens)).toHaveLength(1);
		expect(await db.select().from(emailOutbox)).toHaveLength(1);
	});
});

describe("password recovery", () => {
	it("keeps emailed links usable past the delivery retry deadline", async () => {
		const userId = await seedMigratedUser();
		const issued = await issueRecoveryLink(db, {
			userId,
			purpose: "password_recovery",
			deliveryAvailable: true,
			keyring,
			getRecoveryUrl: () => "https://virtool.test/recover",
		});
		expect(issued.expiresAt.getTime() - Date.now()).toBeGreaterThan(
			EMAIL_DELIVERY_DEADLINE_SECONDS * 1000,
		);
	});

	describe("when a self-service link is already live", () => {
		function issueSelfService(userId: number) {
			return issueRecoveryLink(db, {
				userId,
				purpose: "password_recovery",
				deliveryAvailable: true,
				keyring,
				getRecoveryUrl: () => "https://virtool.test/recover",
			});
		}

		it("keeps a recent link usable and sends nothing", async () => {
			const userId = await seedMigratedUser();
			const issued = await issueSelfService(userId);

			await expect(issueSelfService(userId)).rejects.toBeInstanceOf(
				RecoveryRecentlyIssuedError,
			);

			expect(
				await inspectRecoveryLink(db, issued.token, "password_recovery"),
			).toBe("usable");
			expect(await db.select().from(emailOutbox)).toHaveLength(1);
		});

		it("replaces a link older than the reissue delay", async () => {
			const userId = await seedMigratedUser();
			const first = await issueSelfService(userId);
			await db
				.update(setupTokens)
				.set({ createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000) });

			const second = await issueSelfService(userId);

			expect(
				await inspectRecoveryLink(db, first.token, "password_recovery"),
			).toBe("unusable");
			expect(
				await inspectRecoveryLink(db, second.token, "password_recovery"),
			).toBe("usable");
		});

		it("replaces a recent link whose email failed", async () => {
			const userId = await seedMigratedUser();
			await issueSelfService(userId);
			await db.update(emailOutbox).set({ status: "failed" });

			const second = await issueSelfService(userId);

			expect(
				await inspectRecoveryLink(db, second.token, "password_recovery"),
			).toBe("usable");
		});

		it("still lets an administrator issue a link", async () => {
			const userId = await seedMigratedUser();
			const selfService = await issueSelfService(userId);

			await issueRecoveryLink(db, {
				userId,
				purpose: "administrator_recovery",
				deliveryAvailable: false,
				keyring,
				getRecoveryUrl: () => "unused",
			});

			expect(
				await inspectRecoveryLink(db, selfService.token, "password_recovery"),
			).toBe("usable");
		});
	});

	it("invalidates links when another password change wins", async () => {
		const userId = await seedMigratedUser();
		const issued = await issueRecoveryLink(db, {
			userId,
			purpose: "password_recovery",
			deliveryAvailable: true,
			keyring,
			getRecoveryUrl: () => "https://virtool.test/recover",
		});
		await changePassword(db, {
			userId,
			oldPassword: "current-password-123",
			password: "replacement-password-123",
		});
		expect(
			await inspectRecoveryLink(db, issued.token, "password_recovery"),
		).toBe("unusable");
	});

	it("invalidates administrator links on role changes", async () => {
		const userId = await seedMigratedUser();
		const issued = await issueRecoveryLink(db, {
			userId,
			purpose: "administrator_recovery",
			deliveryAvailable: false,
			keyring,
			getRecoveryUrl: () => "https://virtool.test/recover",
		});
		await setAdministratorRole(db, userId, "full");
		expect(
			await inspectRecoveryLink(db, issued.token, "administrator_recovery"),
		).toBe("unusable");
	});

	it("rechecks issuer authority after target role changes", async () => {
		const userId = await seedMigratedUser();
		const issuerUserId = await seedUser(db, {
			username: "issuer",
			administratorRole: "users",
		});
		await setAdministratorRole(db, userId, "full");
		await expect(
			issueRecoveryLink(db, {
				userId,
				issuerUserId,
				purpose: "administrator_recovery",
				deliveryAvailable: false,
				keyring,
				getRecoveryUrl: () => "https://virtool.test/recover",
			}),
		).rejects.toBeInstanceOf(RecoveryNotEligibleError);
	});

	it.each(["service", "system", "unknown"] as const)(
		"refuses an administrator link for a %s principal",
		async (kind) => {
			const userId = await seedUser(db, { kind });
			await expect(
				issueRecoveryLink(db, {
					userId,
					purpose: "administrator_recovery",
					deliveryAvailable: false,
					keyring,
					getRecoveryUrl: () => "https://virtool.test/recover",
				}),
			).rejects.toBeInstanceOf(RecoveryNotEligibleError);
		},
	);

	it("queues a verified user's recovery link and revokes browser authority after use", async () => {
		const userId = await seedMigratedUser();
		await seedSession(db, userId);
		await seedApiKey(db, userId);
		const issued = await issueRecoveryLink(db, {
			userId,
			purpose: "password_recovery",
			deliveryAvailable: true,
			keyring,
			getRecoveryUrl: (token) => `https://virtool.test/recover#token=${token}`,
		});
		expect(issued.delivery).toBe("queued");
		expect(await getSelfServiceRecoveryTarget(db, " ADA ")).toBe(userId);
		expect(
			await inspectRecoveryLink(db, issued.token, "password_recovery"),
		).toBe("usable");
		const [storedToken] = await db.select().from(setupTokens);
		expect(storedToken?.tokenHash).not.toBe(issued.token);
		const [mail] = await db.select().from(emailOutbox);
		expect(mail?.template).toMatchObject({
			type: "password_recovery",
			expiresInHours: 7,
		});

		const completed = await completePasswordRecovery(
			db,
			issued.token,
			"password_recovery",
			"replacement-password-123",
		);
		expect(completed).toEqual({ userId, emailVerificationCancelled: false });
		const [user] = await db.select().from(users).where(eq(users.id, userId));
		expect(
			await verifyPassword(
				"replacement-password-123",
				user?.password as Buffer,
			),
		).toBe(true);
		expect(await db.select().from(authSessions)).toHaveLength(0);
		expect(await db.select().from(apiKeys)).toHaveLength(1);
		expect(await db.select().from(setupSessions)).toHaveLength(0);
		expect(await db.select().from(setupTokens)).toHaveLength(0);
		expect(
			await inspectRecoveryLink(db, issued.token, "password_recovery"),
		).toBe("unusable");
		await expect(
			completePasswordRecovery(
				db,
				issued.token,
				"password_recovery",
				"another-password-123",
			),
		).rejects.toBeInstanceOf(SetupCredentialError);
	});

	it("reports a pending email verification that recovery cancels", async () => {
		const userId = await seedMigratedUser();
		await beginEmailVerification(db, {
			userId,
			email: "new@example.com",
			deliveryAvailable: true,
			keyring,
			getVerificationUrl: (token) =>
				`https://virtool.test/verify-email#token=${token}`,
		});
		const issued = await issueRecoveryLink(db, {
			userId,
			purpose: "password_recovery",
			deliveryAvailable: true,
			keyring,
			getRecoveryUrl: (token) => `https://virtool.test/recover#token=${token}`,
		});

		const completed = await completePasswordRecovery(
			db,
			issued.token,
			"password_recovery",
			"replacement-password-123",
		);

		expect(completed.emailVerificationCancelled).toBe(true);
		expect(await db.select().from(setupTokens)).toHaveLength(0);
	});

	it("issues copy-only administrator recovery while mail is disabled", async () => {
		const userId = await seedMigratedUser({ emailVerified: false });
		const issued = await issueRecoveryLink(db, {
			userId,
			purpose: "administrator_recovery",
			deliveryAvailable: false,
			keyring,
			getRecoveryUrl: (token) => `https://virtool.test/recover#token=${token}`,
		});
		expect(issued.delivery).toBe("copy_only");
		expect(await db.select().from(emailOutbox)).toHaveLength(0);
		await expect(
			issueRecoveryLink(db, {
				userId,
				purpose: "password_recovery",
				deliveryAvailable: false,
				keyring,
				getRecoveryUrl: () => "unused",
			}),
		).rejects.toBeInstanceOf(RecoveryNotEligibleError);
	});

	it("recovers an unmigrated account through an administrator link only", async () => {
		const userId = await seedUser(db, {
			email: "",
			password: await hashPassword("current-password-123"),
		});
		await seedSession(db, userId);
		await expect(
			issueRecoveryLink(db, {
				userId,
				purpose: "password_recovery",
				deliveryAvailable: true,
				keyring,
				getRecoveryUrl: () => "unused",
			}),
		).rejects.toBeInstanceOf(RecoveryNotEligibleError);
		const issued = await issueRecoveryLink(db, {
			userId,
			purpose: "administrator_recovery",
			deliveryAvailable: true,
			keyring,
			getRecoveryUrl: () => "unused",
		});
		expect(issued.delivery).toBe("copy_only");
		expect(
			await inspectRecoveryLink(db, issued.token, "administrator_recovery"),
		).toBe("usable");
		await expect(
			completePasswordRecovery(
				db,
				issued.token,
				"administrator_recovery",
				"current-password-123",
			),
		).rejects.toBeInstanceOf(RecoveryPasswordReuseError);

		await completePasswordRecovery(
			db,
			issued.token,
			"administrator_recovery",
			"replacement-password-123",
		);

		const [user] = await db.select().from(users).where(eq(users.id, userId));
		expect(user?.authMigratedAt).toBeNull();
		expect(isPasswordHash(user?.password ?? null)).toBe(true);
		expect(
			await verifyPassword(
				"replacement-password-123",
				user?.password as Buffer,
			),
		).toBe(true);
		expect(
			await db
				.select()
				.from(authAccounts)
				.where(eq(authAccounts.userId, userId)),
		).toHaveLength(0);
		expect(
			await db
				.select()
				.from(authSessions)
				.where(eq(authSessions.userId, userId)),
		).toHaveLength(0);
		expect(
			await inspectRecoveryLink(db, issued.token, "administrator_recovery"),
		).toBe("unusable");
	});

	it("clears a revocation when an administrator link is used", async () => {
		const userId = await seedMigratedUser({ emailVerified: false });
		await db
			.update(users)
			.set({ accessRevokedAt: new Date() })
			.where(eq(users.id, userId));
		const issued = await issueRecoveryLink(db, {
			userId,
			purpose: "administrator_recovery",
			deliveryAvailable: false,
			keyring,
			getRecoveryUrl: () => "unused",
		});

		await completePasswordRecovery(
			db,
			issued.token,
			"administrator_recovery",
			"replacement-password-123",
		);

		const [user] = await db.select().from(users).where(eq(users.id, userId));
		expect(user?.accessRevokedAt).toBeNull();
	});

	it("refuses password reuse without consuming the link", async () => {
		const userId = await seedMigratedUser();
		const issued = await issueRecoveryLink(db, {
			userId,
			purpose: "administrator_recovery",
			deliveryAvailable: false,
			keyring,
			getRecoveryUrl: () => "unused",
		});
		await expect(
			completePasswordRecovery(
				db,
				issued.token,
				"administrator_recovery",
				"current-password-123",
			),
		).rejects.toBeInstanceOf(RecoveryPasswordReuseError);
		expect(
			await inspectRecoveryLink(db, issued.token, "administrator_recovery"),
		).toBe("usable");
	});

	it("allows only one concurrent completion of a recovery link", async () => {
		const userId = await seedMigratedUser();
		const issued = await issueRecoveryLink(db, {
			userId,
			purpose: "administrator_recovery",
			deliveryAvailable: false,
			keyring,
			getRecoveryUrl: () => "unused",
		});
		const results = await Promise.allSettled([
			completePasswordRecovery(
				db,
				issued.token,
				"administrator_recovery",
				"first-password-123",
			),
			completePasswordRecovery(
				db,
				issued.token,
				"administrator_recovery",
				"second-password-123",
			),
		]);
		expect(
			results.filter((result) => result.status === "fulfilled"),
		).toHaveLength(1);
		expect(
			results.filter((result) => result.status === "rejected"),
		).toHaveLength(1);
	});
});

describe("security emails", () => {
	async function readNotices() {
		const rows = await db.select().from(emailOutbox);

		return rows
			.filter(
				({ template }) =>
					template.type === "password_changed" ||
					template.type === "email_changed",
			)
			.map(({ recipient, setup_token_id, template }) => ({
				recipient,
				setupTokenId: setup_token_id,
				template,
			}));
	}

	async function changeAddress(userId: number, email: string) {
		let token = "";
		await beginEmailVerification(db, {
			userId,
			email,
			deliveryAvailable: true,
			keyring,
			getVerificationUrl(value) {
				token = value;
				return `https://virtool.test/verify-email#token=${value}`;
			},
		});

		return token;
	}

	it("notifies the account after a self-service password change", async () => {
		const userId = await seedMigratedUser();
		await changePassword(db, {
			userId,
			oldPassword: "current-password-123",
			password: "replacement-password-123",
		});

		expect(await readNotices()).toEqual([
			{
				recipient: "ada@example.com",
				setupTokenId: null,
				template: { type: "password_changed", username: "ada" },
			},
		]);
	});

	it("does not notify for an update that leaves the password alone", async () => {
		const userId = await seedMigratedUser();
		await updateUser(db, userId, { active: false });

		expect(await readNotices()).toEqual([]);
	});

	it.each(["password_recovery", "administrator_recovery"] as const)(
		"notifies the account after a %s reset",
		async (purpose) => {
			const userId = await seedMigratedUser();
			const issued = await issueRecoveryLink(db, {
				userId,
				purpose,
				deliveryAvailable: true,
				keyring,
				getRecoveryUrl: (token) =>
					`https://virtool.test/recover#token=${token}`,
			});
			await completePasswordRecovery(
				db,
				issued.token,
				purpose,
				"replacement-password-123",
			);

			expect(await readNotices()).toEqual([
				{
					recipient: "ada@example.com",
					setupTokenId: null,
					template: { type: "password_changed", username: "ada" },
				},
			]);
		},
	);

	it("does not notify an unverified address", async () => {
		const userId = await seedMigratedUser({ emailVerified: false });
		await changePassword(db, {
			userId,
			oldPassword: "current-password-123",
			password: "replacement-password-123",
		});

		expect(await readNotices()).toEqual([]);
	});

	it("notifies the previous address after an email change", async () => {
		const userId = await seedMigratedUser();
		const token = await changeAddress(userId, "new@example.com");
		await completeEmailVerification(db, token, "change", userId);

		expect(await readNotices()).toEqual([
			{
				recipient: "ada@example.com",
				setupTokenId: null,
				template: { type: "email_changed", username: "ada" },
			},
		]);
	});

	it("does not notify a previous address that was never verified", async () => {
		const userId = await seedMigratedUser({ emailVerified: false });
		const token = await changeAddress(userId, "new@example.com");
		await completeEmailVerification(db, token, "change", userId);

		expect(await readNotices()).toEqual([]);
	});

	it("does not notify when the current address is verified", async () => {
		const userId = await seedMigratedUser({ emailVerified: false });
		const token = await changeAddress(userId, "ada@example.com");
		await completeEmailVerification(db, token, "current", userId);

		expect(await readNotices()).toEqual([]);
	});
});
