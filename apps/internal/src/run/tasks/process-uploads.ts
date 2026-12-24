import { processUploads } from "@virtool/data/uploads/process";
import { z } from "zod";
import { defineTask } from "../framework/define";
import type { TaskContext } from "./registry";

/** `process_uploads` carries nothing. It finds its work in the uploads. */
const payload = z.object({});

/**
 * Check every upload that is processing, and make each one ready or failed.
 *
 * One is queued for each finalized upload, so a task often finds that another
 * has done its work. A file that can't be processed fails its upload and not
 * the task.
 */
export const processUploadsTask = defineTask<typeof payload, TaskContext>({
	type: "process_uploads",
	payload,
	steps: ["process"],
	async run({ ctx, helpers, logger, signal }) {
		await helpers.runStep("process", () =>
			processUploads(ctx.db, ctx.storage, logger, { signal }),
		);
	},
});
