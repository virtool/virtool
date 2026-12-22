import { sql } from "drizzle-orm";
import type { Db } from "../db/pg";

/** Read the process id of the backend that serves a single-connection `db`. */
export async function getBackendPid(db: Db): Promise<number> {
	const [row] = await db.execute<{ pid: number }>(
		sql`select pg_backend_pid() as pid`,
	);
	return Number(row?.pid);
}

/**
 * Resolve once the backend `pid` waits on a lock, or stop polling on abort.
 *
 * `db` must be a different connection from the one that waits.
 */
export async function waitForLockWait(
	db: Db,
	pid: number,
	signal: AbortSignal,
): Promise<void> {
	while (!signal.aborted) {
		const [row] = await db.execute<{ waiting: boolean }>(
			sql`select wait_event_type = 'Lock' as waiting
				from pg_stat_activity where pid = ${pid}`,
		);
		if (row?.waiting) {
			return;
		}
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
}
