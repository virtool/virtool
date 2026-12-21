import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { AUTH_BASE_PATH } from "@virtool/contracts";
import { hasPasskey } from "@virtool/data/auth/passkeys";
import { resolveBrowserSession } from "@virtool/data/auth/session";
import { hasVerifiedTotp } from "@virtool/data/auth/twoFactor";
import { authAccounts } from "@virtool/data/db/schema/auth";
import { APIError } from "better-auth/api";
import { and, eq, isNotNull } from "drizzle-orm";
import { db } from "../composition";
import { ClientError } from "../errors";
import {
	BrowserRestrictionError,
	getBrowserRestrictionByCode,
} from "./browserRestrictions";
import { getSessionFreshRemainingMs } from "./freshness";
import { attributePrincipal, UnauthorizedError } from "./middleware";
import { authenticatedOrEnrolling } from "./policy";
import {
	RECENT_AUTHENTICATION_PATH,
	recentAuthenticationChallengeSchema,
} from "./recentAuthenticationChallenge";

// Each message names only the method that the user chose, so it tells them
// nothing that the choice did not.
const CHALLENGE_MESSAGES = new Map([
	["INVALID_PASSWORD", "The password is not correct."],
	[
		"INVALID_CODE",
		"The code is not correct. Enter the code your app shows now.",
	],
	[
		"SECOND_FACTOR_REQUIRED",
		"Use your authenticator app or a passkey to continue.",
	],
]);

async function checkChallengeResponse(response: Response): Promise<void> {
	if (response.ok) {
		return;
	}
	if (response.status >= 500) {
		throw new Error("Authentication challenge provider failed.");
	}
	if (response.status === 429) {
		throw new ClientError("Too many attempts. Wait and try again.", 429);
	}
	const code = await readErrorCode(response);
	if (response.status === 401 && code === "UNAUTHORIZED") {
		throw new UnauthorizedError();
	}
	const restriction =
		response.status === 403 ? getBrowserRestrictionByCode(code) : null;
	if (restriction) {
		throw new BrowserRestrictionError(restriction);
	}
	throw new ClientError(
		(code && CHALLENGE_MESSAGES.get(code)) ??
			"Authentication challenge failed.",
		400,
	);
}

async function readErrorCode(response: Response): Promise<string | undefined> {
	const body: unknown = await response.json().catch(() => null);
	if (body && typeof body === "object" && "code" in body) {
		return typeof body.code === "string" ? body.code : undefined;
	}
	return undefined;
}

function rethrowReplacementError(err: unknown): never {
	if (
		err instanceof APIError &&
		err.statusCode === 401 &&
		err.body?.code === "STEP_UP_SESSION_ENDED"
	) {
		throw new ClientError("Authentication challenge expired.", 409);
	}
	if (err instanceof APIError && err.statusCode === 401) {
		throw new UnauthorizedError();
	}
	throw err;
}

/** Return how many milliseconds the current browser session remains fresh. */
export const getRecentAuthenticationRemainingFn = createServerFn({
	method: "POST",
})
	.middleware([authenticatedOrEnrolling()])
	.handler(async ({ context }) => {
		const session = await resolveBrowserSession(
			db,
			context.principal.sessionId,
			context.principal.userId,
		);
		if (!session) {
			throw new UnauthorizedError();
		}
		return getSessionFreshRemainingMs(session.createdAt);
	});

/**
 * Return the step-up methods that the current account can use.
 *
 * The password is offered only to an account without TOTP or a passkey.
 */
export const getRecentAuthenticationMethodsFn = createServerFn({
	method: "POST",
})
	.middleware([authenticatedOrEnrolling()])
	.handler(async ({ context }) => {
		const [passwordAccount, totp, passkey] = await Promise.all([
			db
				.select({ id: authAccounts.id })
				.from(authAccounts)
				.where(
					and(
						eq(authAccounts.userId, context.principal.userId),
						eq(authAccounts.providerId, "credential"),
						isNotNull(authAccounts.password),
					),
				)
				.limit(1),
			hasVerifiedTotp(db, context.principal.userId),
			hasPasskey(db, context.principal.userId),
		]);

		return {
			passkey,
			password: passwordAccount.length === 1 && !totp && !passkey,
			totp,
		};
	});

/** Verify one native Better Auth challenge and rotate the browser session. */
export const challengeRecentAuthenticationFn = createServerFn({
	method: "POST",
})
	.middleware([authenticatedOrEnrolling()])
	.validator(recentAuthenticationChallengeSchema)
	.handler(async ({ context, data }) => {
		const [{ auth, handleAuthRequest }, request] = await Promise.all([
			import("./instance"),
			Promise.resolve(getRequest()),
		]);

		const headers = new Headers(request.headers);
		headers.set("content-type", "application/json");
		headers.delete("content-length");
		await checkChallengeResponse(
			await handleAuthRequest(
				new Request(
					new URL(
						`${AUTH_BASE_PATH}${RECENT_AUTHENTICATION_PATH}`,
						request.url,
					),
					{ method: "POST", headers, body: JSON.stringify(data) },
				),
			),
		);

		try {
			const replacement = await auth.api.createStepUpSession({
				headers: request.headers,
			});
			const sessionId = Number(replacement.sessionId);
			if (!Number.isSafeInteger(sessionId)) {
				throw new Error(
					"Better Auth returned an invalid replacement session id",
				);
			}

			attributePrincipal({
				...context.principal,
				sessionId,
				createdAt: replacement.createdAt,
			});

			return {
				createdAt: replacement.createdAt,
				sessionId,
			};
		} catch (err) {
			return rethrowReplacementError(err);
		}
	});
