import { createServerFn } from "@tanstack/react-start";
import { rowIdSchema } from "@virtool/contracts";
import { getTask, getTasks, TaskNotFoundError } from "@virtool/data/tasks/data";
import { z } from "zod";
import { authenticated } from "../auth/policy";
import { db } from "../composition";
import { ClientError } from "../errors";

const taskIdSchema = z.object({
	taskId: rowIdSchema,
});

// Capped at 100, matching `getJobsFn`: the batch exists to collapse one refetch
// per on-screen task into one request, and no view shows more than a page of
// task-bearing rows at once.
const taskIdsSchema = z.object({
	taskIds: z.array(rowIdSchema).min(1).max(100),
});

function rethrowAsHttp(err: unknown): never {
	if (err instanceof TaskNotFoundError) {
		throw new ClientError("Task not found.", 404);
	}
	throw err;
}

export const getTasksFn = createServerFn({ method: "POST" })
	.middleware([authenticated()])
	.validator(taskIdsSchema)
	.handler(async ({ data }) => getTasks(db, data.taskIds));

export const getTaskFn = createServerFn({ method: "POST" })
	.middleware([authenticated()])
	.validator(taskIdSchema)
	.handler(async ({ data }) => {
		try {
			return await getTask(db, data.taskId);
		} catch (err) {
			rethrowAsHttp(err);
		}
	});
