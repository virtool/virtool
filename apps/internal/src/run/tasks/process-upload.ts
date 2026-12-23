import {
	failUploadProcessing,
	UPLOAD_PROCESSING_ERROR,
} from "@virtool/data/uploads/data";
import { processUpload } from "@virtool/data/uploads/process";
import { z } from "zod";
import { defineTask } from "../framework/define";
import type { TaskContext } from "./registry";

/** `process_upload` carries the upload it is to make ready. */
const payload = z.object({ upload_id: z.number().int().positive() });

/**
 * Check a finalized upload and make it ready, or fail it.
 *
 * A file that is itself at fault completes the task, because the task did its
 * work. Only an error that Virtool should look into fails the task.
 */
export const processUploadTask = defineTask<typeof payload, TaskContext>({
	type: "process_upload",
	payload,
	steps: ["process"],
	async cleanup({ ctx, payload, reason, taskId }) {
		// An aborted task runs again, and needs the upload to still be processing.
		if (reason === "failed") {
			await failUploadProcessing(
				ctx.db,
				payload.upload_id,
				taskId,
				UPLOAD_PROCESSING_ERROR,
			);
		}
	},
	async run({ ctx, helpers, logger, payload, signal, taskId }) {
		await helpers.runStep("process", () =>
			processUpload(ctx.db, ctx.storage, logger, {
				signal,
				taskId,
				uploadId: payload.upload_id,
			}),
		);
	},
});
