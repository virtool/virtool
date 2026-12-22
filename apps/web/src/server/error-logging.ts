import { createMiddleware } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import {
	FORBIDDEN_ERROR_NAME,
	MFA_ENROLLMENT_REQUIRED_ERROR_NAME,
	PASSWORD_CHANGE_REQUIRED_ERROR_NAME,
	SESSION_NOT_FRESH_ERROR_NAME,
	SETUP_REQUIRED_ERROR_NAME,
	UNAUTHORIZED_ERROR_NAME,
	UNAVAILABLE_MESSAGE,
} from "@virtool/contracts";
import { isDatabaseUnavailable } from "@virtool/data/db/errors";
import { ClientError } from "./errors";
import { logger } from "./logger";

const FORBIDDEN_ERROR_NAMES = new Set([
	FORBIDDEN_ERROR_NAME,
	MFA_ENROLLMENT_REQUIRED_ERROR_NAME,
	PASSWORD_CHANGE_REQUIRED_ERROR_NAME,
	SESSION_NOT_FRESH_ERROR_NAME,
	SETUP_REQUIRED_ERROR_NAME,
]);

function isExpectedAuthenticationError(err: unknown): err is Error {
	return (
		err instanceof Error &&
		(err.name === UNAUTHORIZED_ERROR_NAME ||
			FORBIDDEN_ERROR_NAMES.has(err.name))
	);
}

/**
 * Global server-function middleware that logs every error a server function
 * raises before it propagates to the client.
 *
 * The client only ever sees a serialized `message`, so the underlying cause of
 * an unexpected failure — most often a Drizzle `DrizzleQueryError` whose real
 * Postgres error lives on `.cause` — is otherwise lost. Logging here, at the one
 * chokepoint every server function passes through, guarantees that cause is
 * recorded regardless of how each feature maps its own domain errors.
 *
 * The error itself says whether it was expected, because the response status
 * can't: server functions don't set one. A `ClientError` with a 4xx status (see
 * each feature's `rethrowAsHttp`) is logged at debug. Expected authentication
 * and authorization rejections omit the error object so routine rejections do
 * not emit stacks or credential-bearing details. Anything else is unexpected
 * and logged at error with its full `cause` chain.
 *
 * An unreachable database is the exception that is rewritten rather than only
 * logged. Postgres restarts for maintenance, so it is logged at warn and
 * rethrown as a 503 `ClientError`: the client shows a message it can act on,
 * and `dropExpectedClientErrors` keeps the restart out of Sentry.
 */
export const errorLoggingMiddleware = createMiddleware({
	type: "function",
}).server(async ({ next, serverFnMeta }) => {
	try {
		return await next();
	} catch (err) {
		// `path` is the incoming request, which during SSR is the page being
		// rendered rather than the function's own URL. `serverFn` is what names the
		// failing handler on both paths.
		const path = new URL(getRequest().url).pathname;
		const serverFn = serverFnMeta.name;

		if (isDatabaseUnavailable(err)) {
			logger.warn({ err, path, serverFn }, "database unavailable");

			throw new ClientError(UNAVAILABLE_MESSAGE, 503);
		}

		if (isExpectedAuthenticationError(err)) {
			logger.debug(
				{ errorName: err.name, path, serverFn },
				"server function rejected request",
			);
		} else if (err instanceof ClientError && err.status < 500) {
			logger.debug(
				{ err, path, serverFn, status: err.status },
				"server function rejected request",
			);
		} else {
			logger.error({ err, path, serverFn }, "unhandled server function error");
		}

		throw err;
	}
});

/**
 * Global request middleware that answers 503 when a raw route fails because
 * Postgres is unreachable.
 *
 * Raw routes run outside the server-function middleware above, so this gives
 * them the same outage handling: a warning, no Sentry report, and a status the
 * caller can retry on.
 */
export const databaseUnavailableMiddleware = createMiddleware().server(
	async ({ next, pathname }) => {
		try {
			return await next();
		} catch (err) {
			if (!isDatabaseUnavailable(err)) {
				throw err;
			}

			logger.warn({ err, path: pathname }, "database unavailable");

			return new Response(UNAVAILABLE_MESSAGE, {
				status: 503,
				headers: { "retry-after": "5" },
			});
		}
	},
);
