import { createServerFn } from "@tanstack/react-start";
import {
	pageSchema,
	perPageSchema,
	rowIdSchema,
	SORT_DIRECTIONS,
	UPLOAD_SORT_FIELDS,
	UPLOAD_TYPES,
	UploadCreateRequest,
	type UploadPolicy,
} from "@virtool/contracts";
import { getSettings } from "@virtool/data/settings/data";
import {
	deleteUpload,
	findUploads,
	getUpload,
	retryUploadProcessing,
} from "@virtool/data/uploads/data";
import { z } from "zod";
import { authenticated, permission } from "../auth/policy";
import { db, storage } from "../composition";
import { ClientError } from "../errors";
import { logger } from "../logger";
import { getUploadErrorResponse } from "./errors";
import { cancelUpload, finalizeUpload, initializeUpload } from "./service";

const findUploadsSchema = z
	.object({
		groupByRun: z.boolean().optional(),
		uploadType: z.enum(UPLOAD_TYPES).optional(),
		page: pageSchema,
		perPage: perPageSchema,
		readyOnly: z.boolean().optional(),
		runId: rowIdSchema.optional(),
		user: rowIdSchema.optional(),
		// A direction without a column has nothing to order by, so the pair is
		// taken together: no column means the default newest-first ordering.
		sort: z.enum(UPLOAD_SORT_FIELDS).optional(),
		direction: z.enum(SORT_DIRECTIONS).default("descending"),
	})
	.optional();

const uploadIdSchema = z.object({
	id: rowIdSchema,
});

function rethrowAsHttp(err: unknown): never {
	const response = getUploadErrorResponse(err);
	if (response) {
		throw new ClientError(response.message, response.status);
	}
	throw err;
}

export const findUploadsFn = createServerFn({ method: "POST" })
	.middleware([authenticated()])
	.validator(findUploadsSchema)
	.handler(async ({ data }) =>
		findUploads(db, {
			groupByRun: data?.groupByRun,
			page: data?.page ?? 1,
			perPage: data?.perPage ?? 25,
			readyOnly: data?.readyOnly,
			runId: data?.runId,
			sort: data?.sort
				? { direction: data.direction, field: data.sort }
				: undefined,
			type: data?.uploadType,
			userId: data?.user,
		}),
	);

export const getUploadFn = createServerFn({ method: "POST" })
	.middleware([authenticated()])
	.validator(uploadIdSchema)
	.handler(async ({ data }) => {
		try {
			return await getUpload(db, data.id);
		} catch (err) {
			return rethrowAsHttp(err);
		}
	});

/** Process a failed upload again. */
export const retryUploadProcessingFn = createServerFn({ method: "POST" })
	.middleware([permission("upload_file")])
	.validator(uploadIdSchema)
	.handler(async ({ data }) => {
		try {
			return await retryUploadProcessing(db, data.id);
		} catch (err) {
			return rethrowAsHttp(err);
		}
	});

export const deleteUploadFn = createServerFn({ method: "POST" })
	.middleware([permission("remove_file")])
	.validator(uploadIdSchema)
	.handler(async ({ data }) => {
		try {
			await deleteUpload(db, storage, logger, data.id);
			return null;
		} catch (err) {
			return rethrowAsHttp(err);
		}
	});

/** Begin a direct upload for the browser client. */
export const initUploadFn = createServerFn({ method: "POST" })
	.middleware([permission("upload_file")])
	.validator(UploadCreateRequest)
	.handler(async ({ data, context }) => {
		try {
			return await initializeUpload(data, context.principal.userId);
		} catch (err) {
			return rethrowAsHttp(err);
		}
	});

/** Expose the upload limit to authenticated users without exposing other settings. */
export const getUploadPolicyFn = createServerFn({ method: "POST" })
	.middleware([authenticated()])
	.handler(async (): Promise<UploadPolicy> => {
		const { maxUploadSize } = await getSettings(db);
		return { maxUploadSize };
	});

/**
 * Finalize a chunked upload once its blocks are committed, returning the upload.
 */
export const finalizeChunkedUploadFn = createServerFn({ method: "POST" })
	.middleware([permission("upload_file")])
	.validator(uploadIdSchema)
	.handler(async ({ data, context }) => {
		try {
			return await finalizeUpload(data.id, context.principal.userId);
		} catch (err) {
			return rethrowAsHttp(err);
		}
	});

/**
 * Cancel a chunked upload that was reserved but never finalized.
 */
export const cancelChunkedUploadFn = createServerFn({ method: "POST" })
	.middleware([permission("upload_file")])
	.validator(uploadIdSchema)
	.handler(async ({ data, context }) => {
		try {
			await cancelUpload(data.id, context.principal.userId);
			return null;
		} catch (err) {
			return rethrowAsHttp(err);
		}
	});
