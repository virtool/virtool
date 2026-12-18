import { createServerFn } from "@tanstack/react-start";
import { rowIdSchema, searchTermSchema } from "@virtool/contracts";
import {
	findHmms,
	getHmm,
	HmmInstallConflictError,
	HmmNotFoundError,
	HmmReleaseError,
} from "@virtool/data/hmm/data";
import { z } from "zod";
import { authenticated, permission } from "../auth/policy";
import { db } from "../composition";
import { ClientError } from "../errors";
import { installUpdate } from "./service";

const findHmmsSchema = z.object({
	page: z.number().int().min(1).default(1),
	perPage: z.number().int().min(1).max(100).default(25),
	term: searchTermSchema,
});

const hmmIdSchema = z.object({
	hmmId: rowIdSchema,
});

function rethrowAsHttp(err: unknown): never {
	if (err instanceof HmmNotFoundError) {
		throw new ClientError("HMM not found.", 404);
	}
	if (err instanceof HmmInstallConflictError) {
		throw new ClientError("Install already in progress.", 409);
	}
	if (err instanceof HmmReleaseError) {
		throw new Error(err.message);
	}
	throw err;
}

export const findHmmsFn = createServerFn({ method: "POST" })
	.middleware([authenticated()])
	.validator(findHmmsSchema)
	.handler(async ({ data }) => findHmms(db, data));

export const getHmmFn = createServerFn({ method: "POST" })
	.middleware([authenticated()])
	.validator(hmmIdSchema)
	.handler(async ({ data }) => {
		try {
			return await getHmm(db, data.hmmId);
		} catch (err) {
			return rethrowAsHttp(err);
		}
	});

export const installHmmFn = createServerFn({ method: "POST" })
	.middleware([permission("modify_hmm")])
	.handler(async ({ context }) => {
		try {
			const installed = await installUpdate(db, context.principal.userId);
			return installed;
		} catch (err) {
			return rethrowAsHttp(err);
		}
	});
