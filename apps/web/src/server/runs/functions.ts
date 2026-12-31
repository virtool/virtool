import { createServerFn, createServerOnlyFn } from "@tanstack/react-start";
import {
	pageSchema,
	perPageSchema,
	type Run,
	type RunSampleSearchResult,
	rowIdSchema,
	searchTermSchema,
} from "@virtool/contracts";
import {
	claimRun,
	findRuns,
	getRun,
	RunAlreadyClaimedError,
	RunClaimForbiddenError,
	RunNotFoundError,
	RunTechnicianForbiddenError,
	RunTechnicianNotFoundError,
	updateRun,
} from "@virtool/data/runs/data";
import {
	countUnreadableRunSamples,
	findSamples,
	resolveSampleActor,
} from "@virtool/data/samples/data";
import { z } from "zod";
import { authenticated } from "../auth/policy";
import { db } from "../composition";
import { ClientError } from "../errors";

const findRunsSchema = z.object({
	instrumentIds: z.array(rowIdSchema).max(100).default([]),
	page: pageSchema,
	perPage: perPageSchema,
	technicianIds: z.array(rowIdSchema).max(100).default([]),
	term: searchTermSchema,
});

const runIdSchema = z.object({
	runId: rowIdSchema,
});

const findRunSamplesSchema = runIdSchema.extend({
	page: pageSchema,
	perPage: perPageSchema,
});

const updateRunSchema = runIdSchema.extend({
	name: z.string().trim().min(1).optional(),
	technicianId: rowIdSchema.nullable().optional(),
});

function rethrowAsHttp(err: unknown): never {
	if (err instanceof RunNotFoundError) {
		throw new ClientError("Run not found.", 404);
	}
	if (err instanceof RunTechnicianNotFoundError) {
		throw new ClientError("Technician does not exist.", 400);
	}
	if (err instanceof RunAlreadyClaimedError) {
		throw new ClientError("The run already has a technician.", 409);
	}
	if (err instanceof RunClaimForbiddenError) {
		throw new ClientError(
			"The technician must be a member of a group that owns the instrument.",
			403,
		);
	}
	if (err instanceof RunTechnicianForbiddenError) {
		throw new ClientError(
			"Only administrators, the current technician, and members of a group that owns the instrument can change the technician.",
			403,
		);
	}
	throw err;
}

// Every run sent to a browser goes through here, because an entry names the
// sample made from it and the user may not have the right to read that sample.
const getRunForUser = createServerOnlyFn(
	async (runId: number, userId: number): Promise<Run> =>
		getRun(db, runId, await resolveSampleActor(db, userId)),
);

export const findRunsFn = createServerFn({ method: "POST" })
	.middleware([authenticated()])
	.validator(findRunsSchema)
	.handler(async ({ data }) => findRuns(db, data));

export const getRunFn = createServerFn({ method: "POST" })
	.middleware([authenticated()])
	.validator(runIdSchema)
	.handler(async ({ context, data }) => {
		try {
			return await getRunForUser(data.runId, context.principal.userId);
		} catch (err) {
			return rethrowAsHttp(err);
		}
	});

/**
 * Find the samples of a run that the caller may read, and count the ones that
 * the caller may not.
 */
export const findRunSamplesFn = createServerFn({ method: "POST" })
	.middleware([authenticated()])
	.validator(findRunSamplesSchema)
	.handler(async ({ context, data }): Promise<RunSampleSearchResult> => {
		const actor = await resolveSampleActor(db, context.principal.userId);

		const [samples, unreadableCount] = await Promise.all([
			findSamples(
				db,
				{
					createdAfter: null,
					createdBefore: null,
					groups: [],
					labels: [],
					page: data.page,
					perPage: data.perPage,
					runId: data.runId,
					sort: { direction: "ascending", field: "name" },
					term: "",
					users: [],
					workflows: [],
				},
				actor,
			),
			countUnreadableRunSamples(db, data.runId, actor),
		]);

		return { ...samples, unreadableCount };
	});

export const updateRunFn = createServerFn({ method: "POST" })
	.middleware([authenticated()])
	.validator(updateRunSchema)
	.handler(async ({ context, data }) => {
		const { userId } = context.principal;
		const { runId, ...values } = data;
		try {
			await updateRun(db, runId, values, userId);
			return await getRunForUser(runId, userId);
		} catch (err) {
			return rethrowAsHttp(err);
		}
	});

/** Make the caller the technician of a run that has none. */
export const claimRunFn = createServerFn({ method: "POST" })
	.middleware([authenticated()])
	.validator(runIdSchema)
	.handler(async ({ context, data }) => {
		const { userId } = context.principal;
		try {
			await claimRun(db, data.runId, userId);
			return await getRunForUser(data.runId, userId);
		} catch (err) {
			return rethrowAsHttp(err);
		}
	});
