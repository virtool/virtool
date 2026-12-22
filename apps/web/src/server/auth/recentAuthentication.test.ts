import {
	CLIENT_ERROR_NAME,
	MFA_ENROLLMENT_REQUIRED_ERROR_NAME,
	PASSWORD_CHANGE_REQUIRED_ERROR_NAME,
} from "@virtool/contracts";
import type { Db } from "@virtool/data/db/pg";
import {
	authAccounts,
	authPasskeys,
	authTwoFactors,
} from "@virtool/data/db/schema/auth";
import { settings } from "@virtool/data/db/schema/settings";
import { users } from "@virtool/data/db/schema/users";
import {
	createTestDatabase,
	type TestDatabase,
} from "@virtool/data/db/test/fixtures";
import { seedSettings } from "@virtool/data/settings/test/fixtures";
import { APIError } from "better-auth/api";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { callServerFn, type SplitServerFnModule } from "../test/serverFn";

const getRequest = vi.fn();
const handleAuthRequest = vi.fn();
const createStepUpSession = vi.fn();
const setContext = vi.fn();
let currentUserId: number | null = null;
let currentSessionId: number | null = null;

vi.mock("@tanstack/react-start/server", () => ({
	getRequest,
}));

vi.mock("@sentry/tanstackstart-react", () => ({
	setContext,
	setUser: vi.fn(),
}));

vi.mock("./instance", () => ({
	handleAuthRequest,
	auth: {
		api: {
			createStepUpSession,
			getSession: vi.fn(async () =>
				currentUserId === null || currentSessionId === null
					? null
					: {
							session: { id: currentSessionId },
							user: { id: currentUserId },
						},
			),
		},
	},
}));

let db: Db;
vi.mock("../composition", () => ({
	get db() {
		return db;
	},
}));

const handlers = (await import(
	"./recentAuthentication.ts?tss-serverfn-split"
)) as SplitServerFnModule;
const { UnauthorizedError } = await import("./middleware");
const { hashPassword } = await import("@virtool/data/auth/password");
const { seedSession, seedUser } = await import(
	"@virtool/data/auth/test/fixtures"
);

let database: TestDatabase;

beforeAll(async () => {
	database = await createTestDatabase();
	db = database.db;
}, 60_000);

afterAll(async () => {
	await database.drop();
});

beforeEach(async () => {
	vi.clearAllMocks();
	currentUserId = null;
	currentSessionId = null;
	await db.delete(users);
	getRequest.mockReturnValue(
		new Request("https://virtool.test/_serverFn/test", {
			headers: {
				cookie: "better-auth.session_token=secret",
				"x-forwarded-for": "192.0.2.1",
			},
		}),
	);
	handleAuthRequest.mockImplementation(async () =>
		Response.json({ status: true }),
	);
	createStepUpSession.mockResolvedValue({
		createdAt: new Date(),
		sessionId: 99,
	});
});

async function signIn({
	totp = false,
	passkey = false,
	createdAt = new Date(),
} = {}) {
	const password = await hashPassword("correct-password");
	const userId = await seedUser(db, { password });
	const now = new Date();
	await db.insert(authAccounts).values({
		accountId: String(userId),
		providerId: "credential",
		userId,
		password: password.toString("utf8"),
		createdAt: now,
		updatedAt: now,
	});
	if (totp) {
		await db.insert(authTwoFactors).values({
			backupCodes: "encrypted",
			secret: "encrypted",
			userId,
			verified: true,
		});
	}
	if (passkey) {
		await db.insert(authPasskeys).values({
			backedUp: true,
			counter: 0,
			credentialID: "credential",
			deviceType: "multiDevice",
			publicKey: "public-key",
			userId,
		});
	}
	const session = await seedSession(db, userId, { createdAt });
	currentUserId = userId;
	currentSessionId = session.sessionId;
	return { session, userId };
}

function call(name: string, data?: unknown) {
	return callServerFn(handlers, name, data);
}

describe("under the required MFA policy", () => {
	beforeEach(async () => {
		await seedSettings(db, { mfaPolicy: "required" });
	});

	afterEach(async () => {
		await db.delete(settings);
	});

	it("lets an unenrolled user confirm their identity", async () => {
		await signIn({ createdAt: new Date(Date.now() - 16 * 60 * 1000) });

		await expect(call("getRecentAuthenticationRemainingFn")).resolves.toBe(0);
		await expect(call("getRecentAuthenticationMethodsFn")).resolves.toEqual({
			passkey: false,
			password: true,
			totp: false,
		});
		await expect(
			call("challengeRecentAuthenticationFn", {
				method: "password",
				password: "correct-password",
			}),
		).resolves.toEqual({ createdAt: expect.any(Date), sessionId: 99 });
		expect(setContext).toHaveBeenCalledWith("credential", {
			id: 99,
			kind: "mfa_enrollment",
		});
	});
});

describe("getRecentAuthenticationMethodsFn", () => {
	it("offers the password to an account without a second factor", async () => {
		await signIn();

		await expect(call("getRecentAuthenticationMethodsFn")).resolves.toEqual({
			passkey: false,
			password: true,
			totp: false,
		});
	});

	it("offers only TOTP to an account with TOTP", async () => {
		await signIn({ totp: true });

		await expect(call("getRecentAuthenticationMethodsFn")).resolves.toEqual({
			passkey: false,
			password: false,
			totp: true,
		});
	});

	it("offers only the passkey to an account with a passkey", async () => {
		await signIn({ passkey: true });

		await expect(call("getRecentAuthenticationMethodsFn")).resolves.toEqual({
			passkey: true,
			password: false,
			totp: false,
		});
	});
});

describe("getRecentAuthenticationRemainingFn", () => {
	it("reports the time left in a fresh session", async () => {
		await signIn({ createdAt: new Date(Date.now() - 60_000) });

		const remaining = await call("getRecentAuthenticationRemainingFn");

		expect(remaining).toBeGreaterThan(0);
		expect(remaining).toBeLessThanOrEqual(15 * 60 * 1000 - 60_000);
	});

	it("reports 0 for a session outside the freshness window", async () => {
		await signIn({ createdAt: new Date(Date.now() - 16 * 60 * 1000) });

		await expect(call("getRecentAuthenticationRemainingFn")).resolves.toBe(0);
	});
});

describe("challengeRecentAuthenticationFn", () => {
	it("uses Better Auth password verification and returns non-secret replacement metadata", async () => {
		await signIn();

		const result = await call("challengeRecentAuthenticationFn", {
			method: "password",
			password: "correct-password",
		});

		const request = handleAuthRequest.mock.calls[0]?.[0] as Request;
		expect(request.url).toBe(
			"https://virtool.test/api/auth/virtool-session/challenge",
		);
		expect(request.method).toBe("POST");
		expect(request.headers.get("x-forwarded-for")).toBe("192.0.2.1");
		expect(request.headers.get("cookie")).toBe(
			"better-auth.session_token=secret",
		);
		expect(await request.json()).toEqual({
			method: "password",
			password: "correct-password",
		});
		expect(createStepUpSession).toHaveBeenCalledWith({
			headers: expect.any(Headers),
		});
		expect(result).toEqual({ createdAt: expect.any(Date), sessionId: 99 });
		expect(JSON.stringify(result)).not.toContain("never-returned");
		expect(setContext).toHaveBeenCalledWith("credential", {
			id: 99,
			kind: "browser",
		});
	});

	it("forwards TOTP challenges to the rate-limited handler", async () => {
		await signIn({ totp: true });

		await call("challengeRecentAuthenticationFn", {
			method: "totp",
			code: "012345",
		});

		const request = handleAuthRequest.mock.calls[0]?.[0] as Request;
		expect(await request.json()).toEqual({ method: "totp", code: "012345" });
	});

	it("forwards passkey assertions to the rate-limited handler", async () => {
		await signIn({ passkey: true });
		const response = {
			id: "credential",
			rawId: "credential",
			type: "public-key",
			response: {
				clientDataJSON: "client-data",
				authenticatorData: "authenticator-data",
				signature: "signature",
			},
			clientExtensionResults: {},
		};

		await call("challengeRecentAuthenticationFn", {
			method: "passkey",
			response,
		});

		const request = handleAuthRequest.mock.calls[0]?.[0] as Request;
		expect(await request.json()).toEqual({ method: "passkey", response });
		expect(createStepUpSession).toHaveBeenCalledTimes(1);
	});

	it.each([
		[
			"password",
			{ method: "password", password: "wrong-password" },
			new APIError("BAD_REQUEST", {
				code: "INVALID_PASSWORD",
				message: "Invalid password",
			}),
			"The password is not correct.",
		],
		[
			"TOTP",
			{ method: "totp", code: "012345" },
			new APIError("UNAUTHORIZED", {
				code: "INVALID_CODE",
				message: "invalid code",
			}),
			"The code is not correct. Enter the code your app shows now.",
		],
	])("names an incorrect %s", async (_, data, error, message) => {
		await signIn({ totp: true });
		handleAuthRequest.mockResolvedValue(
			Response.json(error.body, { status: error.statusCode }),
		);

		await expect(
			call("challengeRecentAuthenticationFn", data),
		).rejects.toMatchObject({ name: CLIENT_ERROR_NAME, message, status: 400 });
		expect(createStepUpSession).not.toHaveBeenCalled();
	});

	it.each([
		new APIError("BAD_REQUEST", {
			code: "TOTP_NOT_ENABLED",
			message: "not enrolled",
		}),
		new APIError("BAD_REQUEST", {
			code: "constructor",
			message: "unexpected",
		}),
	])("returns a generic response for another refusal", async (error) => {
		await signIn({ totp: true });
		handleAuthRequest.mockResolvedValue(
			Response.json(error.body, { status: error.statusCode }),
		);

		await expect(
			call("challengeRecentAuthenticationFn", {
				method: "totp",
				code: "012345",
			}),
		).rejects.toMatchObject({
			name: CLIENT_ERROR_NAME,
			message: "Authentication challenge failed.",
			status: 400,
		});
	});

	it("preserves the handler rate-limit status without rotating the session", async () => {
		await signIn({ totp: true });
		handleAuthRequest.mockResolvedValue(
			Response.json({ message: "Too many requests" }, { status: 429 }),
		);

		await expect(
			call("challengeRecentAuthenticationFn", {
				method: "totp",
				code: "012345",
			}),
		).rejects.toMatchObject({
			name: CLIENT_ERROR_NAME,
			message: "Too many attempts. Wait and try again.",
			status: 429,
		});
		expect(createStepUpSession).not.toHaveBeenCalled();
	});

	it.each([
		["MFA_ENROLLMENT_REQUIRED", MFA_ENROLLMENT_REQUIRED_ERROR_NAME],
		["PASSWORD_CHANGE_REQUIRED", PASSWORD_CHANGE_REQUIRED_ERROR_NAME],
	])("passes a %s restriction through", async (code, name) => {
		await signIn();
		handleAuthRequest.mockResolvedValue(
			Response.json({ code, message: "restricted" }, { status: 403 }),
		);

		await expect(
			call("challengeRecentAuthenticationFn", {
				method: "password",
				password: "correct-password",
			}),
		).rejects.toMatchObject({ name });
		expect(createStepUpSession).not.toHaveBeenCalled();
	});

	it("does not disguise an operational provider failure", async () => {
		await signIn();
		handleAuthRequest.mockRejectedValue(new Error("provider unavailable"));

		await expect(
			call("challengeRecentAuthenticationFn", {
				method: "password",
				password: "correct-password",
			}),
		).rejects.toThrow("provider unavailable");
		expect(createStepUpSession).not.toHaveBeenCalled();
	});

	it("does not treat a handler failure as an invalid credential", async () => {
		await signIn();
		handleAuthRequest.mockResolvedValue(new Response(null, { status: 500 }));
		await expect(
			call("challengeRecentAuthenticationFn", {
				method: "password",
				password: "correct-password",
			}),
		).rejects.toThrow("Authentication challenge provider failed.");
		expect(createStepUpSession).not.toHaveBeenCalled();
	});

	it("preserves unauthorized when the session ends during verification", async () => {
		await signIn();
		handleAuthRequest.mockResolvedValue(
			Response.json({ code: "UNAUTHORIZED" }, { status: 401 }),
		);

		await expect(
			call("challengeRecentAuthenticationFn", {
				method: "password",
				password: "correct-password",
			}),
		).rejects.toBeInstanceOf(UnauthorizedError);
		expect(createStepUpSession).not.toHaveBeenCalled();
	});

	it("returns ordinary unauthorized when the session ends during verification", async () => {
		await signIn();
		createStepUpSession.mockRejectedValue(
			new APIError("UNAUTHORIZED", {
				code: "UNAUTHORIZED",
				message: "Unauthorized",
			}),
		);

		await expect(
			call("challengeRecentAuthenticationFn", {
				method: "password",
				password: "correct-password",
			}),
		).rejects.toBeInstanceOf(UnauthorizedError);
	});

	it("returns an expired challenge when a concurrent replacement wins", async () => {
		await signIn();
		createStepUpSession.mockRejectedValue(
			new APIError("UNAUTHORIZED", {
				code: "STEP_UP_SESSION_ENDED",
				message: "Session ended during authentication",
			}),
		);

		await expect(
			call("challengeRecentAuthenticationFn", {
				method: "password",
				password: "correct-password",
			}),
		).rejects.toMatchObject({
			name: CLIENT_ERROR_NAME,
			message: "Authentication challenge expired.",
			status: 409,
		});
	});
});
