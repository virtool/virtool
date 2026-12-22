import * as Sentry from "@sentry/tanstackstart-react";
import type { ServerConfig } from "@server/configSchema";
import { dropExpectedClientErrors } from "@server/sentryFilters";
import { getCommonOptions } from "@virtool/sentry";

// Server-side Sentry initialisation. The `sentryTanstackStart` build plugin
// finds this file by name and loads it from a Nitro plugin, so the SDK is ready
// before the server binds its port. Nothing imports it directly: an import from
// `server.ts` would bundle a second copy into the SSR chunk and initialise the
// SDK twice. `enableLogs` (set in `getCommonOptions`) is what lets
// `@virtool/logger` forward records via `Sentry.logger`. No DSN means no init,
// so dev and unconfigured deploys are untouched.
//
// `@server/config` is imported dynamically for the same reason `@server/logger`
// is below: a top-level import front-loads the module graph before the SDK
// installs its hooks.
//
// This module evaluates before the startup validation plugin runs, and
// `@server/config` throws as it loads when the environment is invalid. Skip
// initialisation in that case so the validation plugin can report which keys
// are wrong and exit.
const configModule = await import("@server/config").catch(() => undefined);

if (configModule) {
	await initSentry(configModule.config);
}

async function initSentry(config: ServerConfig): Promise<void> {
	const dsn = config.sentryDsn;
	const options = getCommonOptions("web", dsn);

	if (dsn) {
		// Import the profiler lazily and only when configured. `@sentry/profiling-node`
		// pulls in a native CommonJS addon that the Vite/Nitro SSR transform can't
		// process, so a top-level import breaks dev and tests where no DSN is set.
		// Mirrors the DSN-gated `await import` used for the pino→Sentry stream.
		const { nodeProfilingIntegration } = await import("@sentry/profiling-node");
		Sentry.init({
			...options,
			integrations: [nodeProfilingIntegration()],
			beforeSend: dropExpectedClientErrors,
		});

		// Import the logger lazily and only after `Sentry.init`. `@server/logger`
		// transitively pulls in the Sentry SDK graph — it hands the SDK's `logger`
		// to `createSentryLogStream` — so a top-level import would front-load it
		// before Sentry's Node auto-instrumentation has a chance to install its
		// import hooks.
		const { logger } = await import("@server/logger");
		logger.info(
			{ environment: options.environment, foundSentryDsn: true },
			"sentry initialised",
		);
	} else {
		const { logger } = await import("@server/logger");
		logger.info(
			{ environment: options.environment, foundSentryDsn: false },
			"sentry disabled",
		);
	}
}
