import { createServerFn, createServerOnlyFn } from "@tanstack/react-start";
import {
	ANALYSIS_SORT_FIELDS,
	AnalysisCreateRequest,
	AnalysisWorkflow,
	SORT_DIRECTIONS,
} from "@virtool/contracts";
import {
	blastNuvs,
	deleteAnalysis,
	findAnalyses,
	findRecentlyViewedAnalyses,
	getAnalysis,
	getAnalysisResults,
	listAnalysisUsers,
	recordAnalysisView,
} from "@virtool/data/analyses/data";
import {
	resolveSampleActor,
	type SampleRight,
} from "@virtool/data/samples/data";
import { z } from "zod";
import { ForbiddenError } from "../auth/middleware";
import { authenticated } from "../auth/policy";
import { db, storage } from "../composition";
import { ClientError } from "../errors";
import { logger } from "../logger";
import { pageSchema, perPageSchema, rowIdSchema } from "../validation";
import { getAnalysisErrorResponse } from "./errors";
import { createAnalysisForUser, hasAnalysisRights } from "./service";

const analysisIdSchema = z.object({
	analysisId: rowIdSchema,
});

const findAnalysesSchema = z.object({
	sampleId: rowIdSchema.optional(),
	userIds: z.array(rowIdSchema).max(100).default([]),
	workflows: z.array(AnalysisWorkflow).max(100).default([]),
	page: pageSchema,
	perPage: perPageSchema,
	// A direction without a column has nothing to order by, so the pair is
	// applied only once a column is named.
	sort: z.enum(ANALYSIS_SORT_FIELDS).optional(),
	direction: z.enum(SORT_DIRECTIONS).default("descending"),
});

const listAnalysisUsersSchema = z.object({
	sampleId: rowIdSchema,
	workflows: z.array(AnalysisWorkflow).max(100).default([]),
});

const createAnalysisSchema = AnalysisCreateRequest.extend({
	sampleId: rowIdSchema,
});

const blastSchema = analysisIdSchema.extend({
	sequenceIndex: z.number().int().nonnegative(),
});

function rethrowAsHttp(err: unknown): never {
	const response = getAnalysisErrorResponse(err);
	if (response) {
		throw new ClientError(response.message, response.status);
	}
	throw err;
}

// The `authenticated()` floor guarantees a signed-in caller; this enforces the
// rights on the analysis's parent sample that the operation needs on top of it.
const authorizeAnalysis = createServerOnlyFn(
	async (
		analysisId: number,
		userId: number,
		rights: SampleRight[],
	): Promise<void> => {
		if (!(await hasAnalysisRights(analysisId, userId, rights))) {
			throw new ForbiddenError();
		}
	},
);

export const findAnalysesFn = createServerFn({ method: "POST" })
	.middleware([authenticated()])
	.validator(findAnalysesSchema)
	.handler(async ({ context, data }) => {
		const actor = await resolveSampleActor(db, context.principal.userId);

		return findAnalyses(
			db,
			{
				page: data.page,
				perPage: data.perPage,
				sampleId: data.sampleId,
				sort: data.sort
					? { direction: data.direction, field: data.sort }
					: undefined,
				userIds: data.userIds,
				workflows: data.workflows,
			},
			actor,
		);
	});

export const listAnalysisUsersFn = createServerFn({ method: "POST" })
	.middleware([authenticated()])
	.validator(listAnalysisUsersSchema)
	.handler(async ({ context, data }) => {
		const actor = await resolveSampleActor(db, context.principal.userId);

		return listAnalysisUsers(
			db,
			{ sampleId: data.sampleId, workflows: data.workflows },
			actor,
		);
	});

export const findRecentlyViewedAnalysesFn = createServerFn({ method: "POST" })
	.middleware([authenticated()])
	.validator(z.object({ perPage: perPageSchema }))
	.handler(async ({ context, data }) => {
		const actor = await resolveSampleActor(db, context.principal.userId);

		return findRecentlyViewedAnalyses(
			db,
			context.principal.userId,
			data.perPage,
			actor,
		);
	});

export const recordAnalysisViewFn = createServerFn({ method: "POST" })
	.middleware([authenticated()])
	.validator(analysisIdSchema)
	.handler(async ({ context, data }) => {
		try {
			// A view is only recorded for an analysis the caller may read, so a
			// probe of an id they cannot see leaves no trace.
			await authorizeAnalysis(data.analysisId, context.principal.userId, [
				"read",
			]);
			await recordAnalysisView(db, context.principal.userId, data.analysisId);
			return null;
		} catch (err) {
			return rethrowAsHttp(err);
		}
	});

export const getAnalysisFn = createServerFn({ method: "POST" })
	.middleware([authenticated()])
	.validator(analysisIdSchema)
	.handler(async ({ context, data }) => {
		try {
			await authorizeAnalysis(data.analysisId, context.principal.userId, [
				"read",
			]);
			return await getAnalysis(db, data.analysisId);
		} catch (err) {
			return rethrowAsHttp(err);
		}
	});

export const getAnalysisResultsFn = createServerFn({ method: "POST" })
	.middleware([authenticated()])
	.validator(analysisIdSchema)
	.handler(async ({ context, data }) => {
		try {
			await authorizeAnalysis(data.analysisId, context.principal.userId, [
				"read",
			]);
			return await getAnalysisResults(db, data.analysisId);
		} catch (err) {
			return rethrowAsHttp(err);
		}
	});

export const createAnalysisFn = createServerFn({ method: "POST" })
	.middleware([authenticated()])
	.validator(createAnalysisSchema)
	.handler(async ({ context, data }) => {
		try {
			const { sampleId, ...request } = data;
			return await createAnalysisForUser(
				sampleId,
				request,
				context.principal.userId,
			);
		} catch (err) {
			return rethrowAsHttp(err);
		}
	});

export const deleteAnalysisFn = createServerFn({ method: "POST" })
	.middleware([authenticated()])
	.validator(analysisIdSchema)
	.handler(async ({ context, data }) => {
		try {
			await authorizeAnalysis(data.analysisId, context.principal.userId, [
				"read",
				"write",
			]);
			await deleteAnalysis(db, storage, logger, data.analysisId);
			return null;
		} catch (err) {
			return rethrowAsHttp(err);
		}
	});

export const blastNuvsFn = createServerFn({ method: "POST" })
	.middleware([authenticated()])
	.validator(blastSchema)
	.handler(async ({ context, data }) => {
		try {
			await authorizeAnalysis(data.analysisId, context.principal.userId, [
				"write",
			]);

			const blast = await blastNuvs(db, data.analysisId, data.sequenceIndex);

			return blast;
		} catch (err) {
			return rethrowAsHttp(err);
		}
	});
