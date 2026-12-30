import { createServerFn, createServerOnlyFn } from "@tanstack/react-start";
import { hasSufficientAdminRole, rowIdSchema } from "@virtool/contracts";
import { users } from "@virtool/data/db/schema/users";
import {
	findInstruments,
	InstrumentGroupNotFoundError,
	InstrumentNotFoundError,
	updateInstrument,
} from "@virtool/data/instruments/data";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { ForbiddenError } from "../auth/middleware";
import { authenticated } from "../auth/policy";
import { db } from "../composition";
import { ClientError } from "../errors";

const updateInstrumentSchema = z.object({
	instrumentId: rowIdSchema,
	groups: z.array(rowIdSchema).max(100).optional(),
	// An emptied model is an unknown one.
	model: z
		.string()
		.trim()
		.transform((model) => model || null)
		.nullable()
		.optional(),
	name: z.string().trim().min(1).optional(),
});

function rethrowAsHttp(err: unknown): never {
	if (err instanceof InstrumentNotFoundError) {
		throw new ClientError("Instrument not found.", 404);
	}
	if (err instanceof InstrumentGroupNotFoundError) {
		throw new ClientError("Group does not exist.", 400);
	}
	throw err;
}

// The owning groups decide who may use the instrument, so a user who could
// change them could let themselves in.
const assertCanChangeOwners = createServerOnlyFn(
	async (userId: number): Promise<void> => {
		const [row] = await db
			.select({ administratorRole: users.administratorRole })
			.from(users)
			.where(eq(users.id, userId));

		if (!row || !hasSufficientAdminRole("base", row.administratorRole)) {
			throw new ForbiddenError();
		}
	},
);

export const findInstrumentsFn = createServerFn({ method: "POST" })
	.middleware([authenticated()])
	.handler(async () => findInstruments(db));

/** Update an instrument. Only an administrator may send `groups`. */
export const updateInstrumentFn = createServerFn({ method: "POST" })
	.middleware([authenticated()])
	.validator(updateInstrumentSchema)
	.handler(async ({ context, data }) => {
		const { instrumentId, ...values } = data;

		if (values.groups !== undefined) {
			await assertCanChangeOwners(context.principal.userId);
		}

		try {
			return await updateInstrument(db, instrumentId, values);
		} catch (err) {
			return rethrowAsHttp(err);
		}
	});
