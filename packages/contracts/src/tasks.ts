import { z } from "zod";

/**
 * A task the spawner inserts on a schedule.
 *
 * Kept apart from {@link TaskName} because the spawn-outcome counter's label
 * set *is* the schedule: a series for a type nothing ever spawns would sit at
 * zero forever and read as a task that never runs.
 */
export const PeriodicTaskName = z.enum([
	"cleanup_auth_verifications",
	"cleanup_sessions",
	"cleanup_setup_state",
	"deliver_email",
	"evict_caches_lru",
	"reap_orphaned_uploads",
	"recreate_hmm_annotations",
	"refresh_hmms",
	"sweep_blast",
	"timeout_jobs",
]);

export type PeriodicTaskName = z.infer<typeof PeriodicTaskName>;

/**
 * A task created on demand in response to a request.
 *
 * The names don't record which feature creates a task. Producers keep their
 * domain-specific lifecycle local.
 */
export const OnDemandTaskName = z.enum([
	"clone_reference",
	"create_index",
	"import_reference",
	"install_hmms",
	"process_uploads",
]);

export type OnDemandTaskName = z.infer<typeof OnDemandTaskName>;

/**
 * Every task name Virtool runs.
 */
export const TaskName = z.enum([
	...PeriodicTaskName.options,
	...OnDemandTaskName.options,
]);

export type TaskName = z.infer<typeof TaskName>;

/**
 * A background task's live progress and metadata, as it is embedded in the
 * resources a task acts on.
 */
export type Task = {
	complete: boolean;
	createdAt: Date;
	error: string | null;
	id: number;
	progress: number;
	step: string;
	type: string;
};
