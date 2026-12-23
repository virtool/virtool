import type { Keyring } from "@virtool/data/crypto/keyring";
import type { Db } from "@virtool/data/db/pg";
import type { StorageBackend } from "@virtool/storage";
import type { CompleteTaskRegistry } from "../framework/define";
import type { Metrics } from "../metrics/registry";
import { cleanupAuthVerificationsTask } from "./cleanup-auth-verifications";
import { cleanupSessionsTask } from "./cleanup-sessions";
import { cleanupSetupStateTask } from "./cleanup-setup-state";
import { cloneReferenceTask } from "./clone-reference";
import { createIndexTask } from "./create-index";
import { deliverEmailTask } from "./deliver-email";
import { evictCachesLruTask } from "./evict-caches-lru";
import { importReferenceTask } from "./import-reference";
import { installHmmsTask } from "./install-hmms";
import { processUploadsTask } from "./process-uploads";
import { reapOrphanedUploadsTask } from "./reap-orphaned-uploads";
import { recreateHmmAnnotationsTask } from "./recreate-hmm-annotations";
import { refreshHmmsTask } from "./refresh-hmms";
import { sweepBlastTask } from "./sweep-blast";
import { timeoutJobsTask } from "./timeout-jobs";

/**
 * What every task handler is given as `ctx`.
 *
 * The handles a body needs and cannot construct: it is handed a database and
 * object storage the way a `data.ts` function is. Its logger, its payload and
 * its `taskId` arrive on `TaskHandlerArgs` instead.
 */
export type TaskContext = {
	db: Db;
	storage: StorageBackend;
	keyring: Keyring;
	metrics: Metrics;
};

/**
 * Every task type this process claims and runs.
 *
 * The keys are the runner's allowed-types filter, handed to `acquireTask`. That
 * is the whole of how an unrecognised `tasks.type` is rejected: a row naming a
 * task absent from here is never claimed, so it stays queued rather than being
 * dispatched to nothing. Nothing validates the column, and nothing needs to
 * — the filter is the registry, so the two cannot disagree.
 *
 * Written as a literal map rather than derived from each body's `type`, so the
 * set of names this process claims is greppable in one place. A key that
 * disagrees with its body's `type` would claim under one name and dispatch
 * another; `registry.test.ts` fails on any that do.
 *
 * A body's file takes its `type` in kebab-case.
 */
export const taskRegistry: CompleteTaskRegistry<TaskContext> = {
	cleanup_auth_verifications: cleanupAuthVerificationsTask,
	cleanup_sessions: cleanupSessionsTask,
	cleanup_setup_state: cleanupSetupStateTask,
	clone_reference: cloneReferenceTask,
	create_index: createIndexTask,
	deliver_email: deliverEmailTask,
	evict_caches_lru: evictCachesLruTask,
	import_reference: importReferenceTask,
	install_hmms: installHmmsTask,
	process_uploads: processUploadsTask,
	reap_orphaned_uploads: reapOrphanedUploadsTask,
	recreate_hmm_annotations: recreateHmmAnnotationsTask,
	refresh_hmms: refreshHmmsTask,
	sweep_blast: sweepBlastTask,
	timeout_jobs: timeoutJobsTask,
};
