import { createServerFn, createServerOnlyFn } from "@tanstack/react-start";
import { SampleCreateRequest, SampleUpdateRequest } from "@virtool/contracts";
import {
	deleteSample,
	findRecentlyViewedSamples,
	getSample,
	getSampleOwnerId,
	listSampleGroups,
	recordSampleView,
	resolveSampleActor,
	type SampleRight,
	updateSample,
	updateSampleRights,
} from "@virtool/data/samples/data";
import { z } from "zod";
import { ForbiddenError } from "../auth/middleware";
import { authenticated, permission } from "../auth/policy";
import { db, storage } from "../composition";
import { ClientError } from "../errors";
import { logger } from "../logger";
import { perPageSchema, rowIdSchema } from "../validation";
import { getSampleErrorResponse } from "./errors";
import {
	createSampleForUser,
	findSamplesForUser,
	findSamplesSchema,
	hasSampleRight,
} from "./service";

const sampleIdSchema = z.object({
	sampleId: rowIdSchema,
});

// The group id (or legacy string), or null when none applies. `""` and `"none"`
// both mean "no group".
const groupSchema = z.union([z.number().int(), z.string(), z.null()]);

const updateSampleSchema = sampleIdSchema.extend(SampleUpdateRequest.shape);

const updateRightsSchema = sampleIdSchema.extend({
	allRead: z.boolean().optional(),
	allWrite: z.boolean().optional(),
	group: groupSchema.optional(),
	groupRead: z.boolean().optional(),
	groupWrite: z.boolean().optional(),
});

// Job states from which a sample may be deleted: the terminal states, where the
// creation job is finished and will not resume.
const DELETABLE_JOB_STATES = new Set(["cancelled", "failed", "succeeded"]);

function rethrowAsHttp(err: unknown): never {
	const response = getSampleErrorResponse(err);
	if (response) {
		throw new ClientError(response.message, response.status);
	}
	throw err;
}

// The `authenticated()` floor guarantees a signed-in caller; this enforces the
// per-sample right the operation needs on top of it.
const authorizeSample = createServerOnlyFn(
	async (
		sampleId: number,
		userId: number,
		right: SampleRight,
	): Promise<void> => {
		if (!(await hasSampleRight(sampleId, userId, right))) {
			throw new ForbiddenError();
		}
	},
);

export const findSamplesFn = createServerFn({ method: "POST" })
	.middleware([authenticated()])
	.validator(findSamplesSchema)
	.handler(({ context, data }) =>
		findSamplesForUser(data, context.principal.userId),
	);

export const findRecentlyViewedSamplesFn = createServerFn({ method: "POST" })
	.middleware([authenticated()])
	.validator(z.object({ perPage: perPageSchema }))
	.handler(async ({ context, data }) => {
		const actor = await resolveSampleActor(db, context.principal.userId);

		return findRecentlyViewedSamples(
			db,
			context.principal.userId,
			data.perPage,
			actor,
		);
	});

export const recordSampleViewFn = createServerFn({ method: "POST" })
	.middleware([authenticated()])
	.validator(sampleIdSchema)
	.handler(async ({ context, data }) => {
		try {
			// A view is only recorded for a sample the caller may read, so a probe
			// of an id they cannot see leaves no trace.
			await authorizeSample(data.sampleId, context.principal.userId, "read");
			await recordSampleView(db, context.principal.userId, data.sampleId);
			return null;
		} catch (err) {
			return rethrowAsHttp(err);
		}
	});

export const listSampleGroupsFn = createServerFn({ method: "POST" })
	.middleware([authenticated()])
	.handler(async ({ context }) => {
		const actor = await resolveSampleActor(db, context.principal.userId);
		return listSampleGroups(db, actor);
	});

export const getSampleFn = createServerFn({ method: "POST" })
	.middleware([authenticated()])
	.validator(sampleIdSchema)
	.handler(async ({ context, data }) => {
		try {
			await authorizeSample(data.sampleId, context.principal.userId, "read");
			return await getSample(db, data.sampleId);
		} catch (err) {
			return rethrowAsHttp(err);
		}
	});

export const createSampleFn = createServerFn({ method: "POST" })
	.middleware([permission("create_sample")])
	.validator(SampleCreateRequest)
	.handler(async ({ context, data }) => {
		try {
			return await createSampleForUser(data, context.principal.userId);
		} catch (err) {
			return rethrowAsHttp(err);
		}
	});

export const updateSampleFn = createServerFn({ method: "POST" })
	.middleware([authenticated()])
	.validator(updateSampleSchema)
	.handler(async ({ context, data }) => {
		const { sampleId, ...values } = data;
		try {
			await authorizeSample(sampleId, context.principal.userId, "write");
			return await updateSample(db, sampleId, values);
		} catch (err) {
			return rethrowAsHttp(err);
		}
	});

export const deleteSampleFn = createServerFn({ method: "POST" })
	.middleware([authenticated()])
	.validator(sampleIdSchema)
	.handler(async ({ context, data }) => {
		try {
			await authorizeSample(data.sampleId, context.principal.userId, "write");

			const sample = await getSample(db, data.sampleId);

			// A sample whose creation job is still running cannot be deleted.
			if (!sample.ready) {
				if (!sample.job) {
					throw new ClientError(
						"Unfinalized samples without jobs cannot be deleted.",
						400,
					);
				}
				if (!DELETABLE_JOB_STATES.has(sample.job.state)) {
					throw new ClientError(
						`Cannot delete sample with active job (current state: ${sample.job.state}).`,
						400,
					);
				}
			}

			await deleteSample(db, storage, logger, data.sampleId);
			return null;
		} catch (err) {
			return rethrowAsHttp(err);
		}
	});

export const updateSampleRightsFn = createServerFn({ method: "POST" })
	.middleware([authenticated()])
	.validator(updateRightsSchema)
	.handler(async ({ context, data }) => {
		const { sampleId, ...values } = data;

		// Rights mutation is gated more tightly than read/write: only the owner or
		// a full administrator may change them. A missing sample is a 404, not a
		// 403 — the owner lookup returns null for both.
		const ownerId = await getSampleOwnerId(db, sampleId);

		if (ownerId === null) {
			throw new ClientError("Sample not found.", 404);
		}

		const actor = await resolveSampleActor(db, context.principal.userId);

		// Only the owner or a full administrator may change a sample's rights.
		if (!actor.isAdmin && actor.userId !== ownerId) {
			throw new ForbiddenError();
		}

		try {
			return await updateSampleRights(db, sampleId, values);
		} catch (err) {
			return rethrowAsHttp(err);
		}
	});
