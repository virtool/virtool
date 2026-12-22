import {
	type ApiKey,
	CLIENT_ERROR_NAME,
	type ServiceAccount,
} from "@virtool/contracts";
import type { Db } from "@virtool/data/db/pg";
import { apiKeys } from "@virtool/data/db/schema/apiKeys";
import { users } from "@virtool/data/db/schema/users";
import {
	createTestDatabase,
	type TestDatabase,
} from "@virtool/data/db/test/fixtures";
import { eq } from "drizzle-orm";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { callServerFn, type SplitServerFnModule } from "../test/serverFn";
import { silenceLogs } from "../test/silenceLogs";

const getRequest = vi.fn();
let currentUserId: number | null = null;
let currentSessionId: number | null = null;

vi.mock("@tanstack/react-start/server", () => ({
	deleteCookie: vi.fn(),
	getCookie: vi.fn(),
	getRequest,
	setCookie: vi.fn(),
}));

vi.mock("@sentry/tanstackstart-react", () => ({
	captureException: vi.fn(),
	setUser: vi.fn(),
	setContext: vi.fn(),
}));

vi.mock("../auth/instance", () => ({
	auth: {
		api: {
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

vi.mock("@virtool/data/events/emit", () => ({
	createEmitter: vi.fn(),
	emit: vi.fn(),
}));

let db: Db;
vi.mock("../composition", () => ({
	client: {},
	get db() {
		return db;
	},
}));

const handlers = (await import(
	"./serviceAccountFunctions.ts?tss-serverfn-split"
)) as SplitServerFnModule;
const { seedApiKey, seedSession, seedUser } = await import(
	"@virtool/data/auth/test/fixtures"
);
const { SESSION_FRESH_AGE_SECONDS } = await import("../auth/freshness");
const { SessionNotFreshError } = await import("../auth/policy");
const { verifyApiKey } = await import("../auth/verify");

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
	silenceLogs();
	currentUserId = null;
	currentSessionId = null;
	await db.delete(users);
	getRequest.mockReturnValue(
		new Request("https://virtool.test/_serverFn/test"),
	);
});

async function signIn(
	administratorRole: "base" | "full" | "users" | null,
	createdAt = new Date(),
): Promise<number> {
	const userId = await seedUser(db, {
		administratorRole,
		authMigratedAt: new Date(),
		username: "caller",
	});
	const session = await seedSession(db, userId, { createdAt });
	currentUserId = userId;
	currentSessionId = session.sessionId;
	return userId;
}

function call(name: string, data?: unknown) {
	return callServerFn(handlers, name, data);
}

/** Every function in the module, with input that its validator accepts. */
function getCalls(userId: number): [string, unknown][] {
	return [
		["listServiceAccountsFn", undefined],
		["getServiceAccountFn", { userId }],
		["createServiceAccountFn", { username: "other" }],
		["updateServiceAccountFn", { userId, active: false }],
		["convertUserToServiceAccountFn", { userId }],
		["findServiceAccountApiKeysFn", { userId }],
		["createServiceAccountApiKeyFn", { userId, name: "key" }],
		["updateServiceAccountApiKeyFn", { userId, keyId: 1 }],
		["deleteServiceAccountApiKeyFn", { userId, keyId: 1 }],
	];
}

it.each(["base", null] as const)(
	"refuses a caller with the %s role",
	async (role) => {
		await signIn(role);
		const userId = await seedUser(db, { kind: "service", username: "robot" });
		const calls = getCalls(userId);

		expect(
			calls.map(([name]) => `${name}_createServerFn_handler`).sort(),
		).toEqual(Object.keys(handlers).sort());
		for (const [name, data] of calls) {
			await expect(call(name, data), name).rejects.toThrow("Forbidden");
		}
	},
);

it("refuses every change from a stale session", async () => {
	await signIn(
		"full",
		new Date(Date.now() - SESSION_FRESH_AGE_SECONDS * 1000 - 1000),
	);
	const userId = await seedUser(db, { kind: "service", username: "robot" });

	for (const [name, data] of getCalls(userId)) {
		if (/^(create|update|convert|delete)/.test(name)) {
			await expect(call(name, data), name).rejects.toBeInstanceOf(
				SessionNotFreshError,
			);
		}
	}
});

it("creates an account whose key works until the account is deactivated", async () => {
	await signIn("users");

	const { id: userId } = (await call("createServiceAccountFn", {
		username: "Uploader",
	})) as ServiceAccount;
	const { key } = (await call("createServiceAccountApiKeyFn", {
		userId,
		name: "transfer",
		permissions: { upload_file: true },
	})) as ApiKey & { key: string };

	expect(await verifyApiKey(db, "uploader", key)).toMatchObject({
		userId,
		permissions: { create_sample: false, upload_file: true },
	});

	await call("updateServiceAccountFn", { userId, active: false });

	expect(await verifyApiKey(db, "uploader", key)).toBeNull();
});

it.each([
	["unknown", "Reserved username: unknown"],
	["no spaces", /Username must have/],
	["job_runner", /can't start with/],
])("refuses the username %s", async (username, message) => {
	await signIn("users");

	await expect(call("createServiceAccountFn", { username })).rejects.toThrow(
		message,
	);
});

describe("API keys of a human user", () => {
	it("stay out of reach", async () => {
		await signIn("full");
		const userId = await seedUser(db, { username: "alice" });
		await seedApiKey(db, userId);
		const [key] = await db.select().from(apiKeys);
		const keyId = key?.id;

		for (const [name, data] of [
			["findServiceAccountApiKeysFn", { userId }],
			["createServiceAccountApiKeyFn", { userId, name: "key" }],
			[
				"updateServiceAccountApiKeyFn",
				{ userId, keyId, permissions: { upload_file: true } },
			],
			["deleteServiceAccountApiKeyFn", { userId, keyId }],
		] as const) {
			await expect(call(name, data), name).rejects.toMatchObject({
				name: CLIENT_ERROR_NAME,
				status: 404,
			});
		}
		expect(await db.select().from(apiKeys)).toEqual([key]);
	});
});

describe("convertUserToServiceAccountFn", () => {
	it("stops the user's old key", async () => {
		await signIn("users");
		const userId = await seedUser(db, { username: "uploader" });
		const key = await seedApiKey(db, userId);

		await call("convertUserToServiceAccountFn", { userId });

		expect(await verifyApiKey(db, "uploader", key)).toBeNull();
		const [row] = await db.select().from(users).where(eq(users.id, userId));
		expect(row?.kind).toBe("service");
	});

	it("refuses the caller's own account", async () => {
		const userId = await signIn("full");

		await expect(
			call("convertUserToServiceAccountFn", { userId }),
		).rejects.toMatchObject({
			message: "Cannot convert own account",
			status: 400,
		});
	});

	it("refuses an administrator target without the full role", async () => {
		await signIn("users");
		const userId = await seedUser(db, {
			administratorRole: "base",
			username: "bob",
		});

		await expect(
			call("convertUserToServiceAccountFn", { userId }),
		).rejects.toThrow("Forbidden");
	});
});
