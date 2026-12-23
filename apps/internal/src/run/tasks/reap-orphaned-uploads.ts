import { getSettings } from "@virtool/data/settings/data";
import {
	failStrandedUploads,
	reapStaleUploads,
	sweepDeletedUploads,
} from "@virtool/data/uploads/data";
import { recordUploadUsage } from "@virtool/data/uploads/usage";
import { z } from "zod";
import { defineTask } from "../framework/define";
import type { TaskContext } from "./registry";

/**
 * `reap_orphaned_uploads` is spawned on a schedule and carries nothing.
 *
 * `z.object` strips unknown keys, so a row already written carrying one this
 * body does not read still runs.
 */
const payload = z.object({});

const SECONDS_PER_DAY = 24 * 60 * 60;

/**
 * Delete unfinished uploads, and finish the removal of deleted uploads.
 *
 * The settings row gives the age for unfinished uploads and can turn the sweep
 * off. A task still spawns while the sweep is off, and completes without
 * deleting anything.
 *
 * Each run also fails uploads left `processing` by a task that ended without
 * recording a result, also when the sweep is off. Users can then retry them.
 *
 * Each run then records an upload usage snapshot, also when the sweep is off.
 * It records after the sweep, so that the snapshot shows the result of the run.
 * The snapshot is keyed by the task ID, so a reclaimed task records it only
 * one time.
 *
 * The type keeps the name of the sweep it once ran, because rows already
 * written carry it.
 *
 * `report` takes a fraction where the data layer publishes percent.
 */
export const reapOrphanedUploadsTask = defineTask<typeof payload, TaskContext>({
	type: "reap_orphaned_uploads",
	payload,
	// The name is written to the row's `step` column, which is what the UI shows
	// and what rows already written carry, so it is fixed.
	steps: ["reap"],
	async run({ ctx, helpers, logger, signal, taskId }) {
		await helpers.runStep("reap", async (report) => {
			const stranded = await failStrandedUploads(ctx.db);

			if (stranded.length > 0) {
				logger.warn(
					{ uploadIds: stranded },
					"failed uploads whose processing task had ended",
				);
			}

			const { uploadSweepAgeDays, uploadSweepEnabled } = await getSettings(
				ctx.db,
			);

			const ageSeconds = uploadSweepAgeDays * SECONDS_PER_DAY;

			if (uploadSweepEnabled) {
				const stale = await reapStaleUploads(
					ctx.db,
					ctx.storage,
					logger,
					ageSeconds,
					signal,
				);

				if (stale.found > 0) {
					logger.info(
						{ found: stale.found, deleted: stale.deleted },
						"reaped stale pending uploads",
					);
				}

				const swept = await sweepDeletedUploads(
					ctx.db,
					ctx.storage,
					logger,
					async (percent) => {
						report(percent / 100);
					},
					signal,
				);

				if (swept.objects > 0 || swept.rows > 0) {
					logger.info(
						{ objects: swept.objects, rows: swept.rows },
						"swept deleted uploads",
					);
				}
			} else {
				logger.info("upload sweep is disabled");
			}

			await recordUploadUsage(ctx.db, taskId, ageSeconds);
		});
	},
});
