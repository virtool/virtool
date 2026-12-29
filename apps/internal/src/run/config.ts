import { resolveFileBacked } from "@virtool/env";
import type { StorageConfig } from "@virtool/storage";
import { z } from "zod";
import {
	buildStorageConfig,
	optional,
	STORAGE_ENV_SHAPE,
} from "../storageConfig";

/** postgres-js pool size when `VT_POSTGRES_POOL_MAX` is unset. */
const DEFAULT_POSTGRES_POOL_MAX = 10;

/**
 * Port the probe and metrics listener binds when `VT_TASKS_PROBE_PORT` is
 * unset.
 *
 * The value is arbitrary — this process serves no traffic and has no Service —
 * but it is fixed here and documented rather than left to drift.
 */
const DEFAULT_PROBE_PORT = 9900;

/**
 * Seconds the shutdown sequence may take before the backstop gives up, when
 * `VT_TASKS_SHUTDOWN_TIMEOUT` is unset.
 *
 * It must sit below the container's shutdown grace period, leaving enough time
 * for the listener close, pool drain, and Sentry flush after the pre-stop hook.
 *
 * It has to cover {@link DEFAULT_DRAIN_TIMEOUT} and leave enough behind for the
 * listener close, the pool drain and the Sentry flush, which divide the
 * remainder between them.
 */
const DEFAULT_SHUTDOWN_TIMEOUT = 40;

/**
 * Seconds in-flight tasks are given to finish on shutdown, when
 * `VT_TASKS_DRAIN_TIMEOUT` is unset.
 *
 * Tasks can outlast any practical termination grace period, so this timeout
 * bounds the wait rather than guaranteeing completion. The runner then releases
 * the task, making it claimable again immediately instead of waiting for the
 * full `TASK_LEASE_SECONDS`.
 */
const DEFAULT_DRAIN_TIMEOUT = 25;

/** Everything this process reads from the environment at startup. */
export type TasksConfig = {
	postgresUrl: string;
	postgresPoolMax: number;
	probePort: number;
	/** Seconds the shutdown sequence may run before the backstop gives up. */
	shutdownTimeout: number;
	/**
	 * Seconds in-flight tasks are given to finish before their claims are
	 * released. Part of {@link TasksConfig.shutdownTimeout}, not additional to it.
	 */
	drainTimeout: number;
	/**
	 * Gates the Prometheus scrape endpoint. Unset leaves `/metrics` reporting
	 * 404, so a deployment never starts exposing internals on upgrade.
	 */
	metricsToken: string | undefined;
	/** Unset disables Sentry entirely, which is what dev and CI want. */
	sentryDsn: string | undefined;
	/** Active key for encrypting secrets stored by Virtool. */
	encryptionKey: string | undefined;
	/** Previous encryption key accepted during rotation. */
	encryptionKeyPrevious: string | undefined;
	storage: StorageConfig;
};

const TasksEnv = z.object({
	VT_POSTGRES_URL: z.string().url(),
	// Deployment tooling routinely injects an empty string for a value it has
	// nothing to put in; treat that as unset so the default applies rather than
	// coercing "" to 0 and failing the `.positive()` check at startup.
	VT_POSTGRES_POOL_MAX: z.preprocess(
		(value) => (value === "" ? undefined : value),
		z.coerce.number().int().positive().optional(),
	),
	VT_TASKS_PROBE_PORT: z.preprocess(
		(value) => (value === "" ? undefined : value),
		z.coerce.number().int().positive().optional(),
	),
	VT_TASKS_SHUTDOWN_TIMEOUT: z.preprocess(
		(value) => (value === "" ? undefined : value),
		z.coerce.number().int().positive().optional(),
	),
	VT_TASKS_DRAIN_TIMEOUT: z.preprocess(
		(value) => (value === "" ? undefined : value),
		z.coerce.number().int().positive().optional(),
	),
	VT_METRICS_TOKEN: optional(),
	VT_SENTRY_DSN: optional(),
	VT_ENCRYPTION_KEY: optional(),
	VT_ENCRYPTION_KEY_PREVIOUS: optional(),
	...STORAGE_ENV_SHAPE,
});

/**
 * Reject a drain window the shutdown budget cannot hold.
 *
 * The drain is a share of that budget, not an addition to it, and the shutdown
 * controller silently takes the smaller of the two — so a drain set past the
 * budget would quietly become a shorter one, and the operator who raised it
 * would see no effect and no complaint. The three steps that follow the drain
 * divide what is left, so the two values cannot be equal either.
 */
function checkDrainFits(
	ctx: z.RefinementCtx,
	drainTimeout: number,
	shutdownTimeout: number,
): void {
	if (drainTimeout < shutdownTimeout) {
		return;
	}

	ctx.addIssue({
		code: "custom",
		path: ["VT_TASKS_DRAIN_TIMEOUT"],
		message: `VT_TASKS_DRAIN_TIMEOUT (${drainTimeout}) must be less than VT_TASKS_SHUTDOWN_TIMEOUT (${shutdownTimeout}), which it is a share of`,
	});
}

const TasksEnvSchema = TasksEnv.transform((raw, ctx) => {
	const shutdownTimeout =
		raw.VT_TASKS_SHUTDOWN_TIMEOUT ?? DEFAULT_SHUTDOWN_TIMEOUT;
	const drainTimeout = raw.VT_TASKS_DRAIN_TIMEOUT ?? DEFAULT_DRAIN_TIMEOUT;

	checkDrainFits(ctx, drainTimeout, shutdownTimeout);

	return {
		postgresUrl: raw.VT_POSTGRES_URL,
		postgresPoolMax: raw.VT_POSTGRES_POOL_MAX ?? DEFAULT_POSTGRES_POOL_MAX,
		probePort: raw.VT_TASKS_PROBE_PORT ?? DEFAULT_PROBE_PORT,
		shutdownTimeout,
		drainTimeout,
		metricsToken: raw.VT_METRICS_TOKEN,
		sentryDsn: raw.VT_SENTRY_DSN,
		encryptionKey: raw.VT_ENCRYPTION_KEY,
		encryptionKeyPrevious: raw.VT_ENCRYPTION_KEY_PREVIOUS,
		storage: buildStorageConfig(raw, ctx),
	};
});

/**
 * Every environment key this process reads.
 *
 * Derived from the schema rather than listed by hand, because the `<KEY>_FILE`
 * resolution below walks it: a key missing from this list silently loses its
 * file variant and reads only the plain environment. `config.test.ts` asserts
 * every entry carries the `VT_` prefix.
 */
export const TASKS_ENV_KEYS: string[] = Object.keys(TasksEnv.shape);

/**
 * Resolve this process's configuration from the environment.
 *
 * A function rather than a module-scope constant, and the whole reason this app
 * has no configuration singleton: `bootstrap` calls it, everything downstream
 * receives the result as an argument. Importing any module in this app must not
 * force an environment parse.
 *
 * Every key also accepts a `<KEY>_FILE` variant naming a file to read the value
 * from, via the resolver shared with `apps/web` and the `serve` subcommand in
 * `@virtool/env`. It is imported rather than copied so the precedence
 * rule — the file wins over a plain variable of the same name — cannot drift
 * between the three services.
 */
export function parseTasksConfig(
	env: NodeJS.ProcessEnv = process.env,
): TasksConfig {
	return TasksEnvSchema.parse(resolveFileBacked(TASKS_ENV_KEYS, env));
}
