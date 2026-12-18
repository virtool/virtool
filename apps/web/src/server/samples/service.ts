import {
	SAMPLE_SORT_FIELDS,
	type Sample,
	type SampleCreateRequest,
	type SampleSearchResult,
	SORT_DIRECTIONS,
} from "@virtool/contracts";
import {
	checkSampleRight,
	createSample,
	findSamples,
	resolveSampleActor,
	type SampleRight,
} from "@virtool/data/samples/data";
import { z } from "zod";
import { db } from "../composition";
import {
	calendarDateSchema,
	pageSchema,
	perPageSchema,
	rowIdSchema,
	searchTermSchema,
} from "../validation";

/** The filters, order, and page a sample search accepts on either transport. */
export const findSamplesSchema = z.object({
	page: pageSchema,
	perPage: perPageSchema,
	term: searchTermSchema,
	labels: z.array(rowIdSchema).max(100).default([]),
	workflows: z.array(z.string().max(100)).max(100).default([]),
	users: z.array(rowIdSchema).max(100).default([]),
	groups: z.array(rowIdSchema).max(100).default([]),
	createdAfter: calendarDateSchema.optional(),
	createdBefore: calendarDateSchema.optional(),
	// A direction without a column falls back to the creation date below, so a
	// shareable ``direction`` URL still orders the implicit column it marks.
	sort: z.enum(SAMPLE_SORT_FIELDS).optional(),
	direction: z.enum(SORT_DIRECTIONS).default("descending"),
});

function coerceGroup(group: string | number | null | undefined): number | null {
	if (group == null || group === "" || group === "none") {
		return null;
	}
	return typeof group === "number" ? group : Number(group);
}

/**
 * Whether a user holds a right on a sample.
 *
 * A nonexistent sample returns `true`, so the subsequent fetch surfaces a 404
 * rather than a misleading 403.
 */
export async function hasSampleRight(
	sampleId: number,
	userId: number,
	right: SampleRight,
): Promise<boolean> {
	const actor = await resolveSampleActor(db, userId);
	return checkSampleRight(db, sampleId, actor, right);
}

/** Create a sample owned by `userId` and queue its creation job. */
export function createSampleForUser(
	data: SampleCreateRequest,
	userId: number,
): Promise<Sample> {
	return createSample(db, {
		name: data.name,
		host: data.host,
		isolate: data.isolate,
		locale: data.locale,
		notes: data.notes,
		libraryType: data.libraryType,
		group: coerceGroup(data.group),
		subtractions: data.subtractions,
		labels: data.labels,
		files: data.files,
		userId,
	});
}

// A date filter names calendar days, but `created_at` is stored as a UTC
// instant. Both bounds resolve against UTC midnight so that a filtered month
// holds the same samples whatever timezone the viewer picked it in.
function startOfUtcDay(date: string): Date {
	return new Date(`${date}T00:00:00.000Z`);
}

// The upper bound covers the whole of its own day, so it resolves to the start
// of the day after — the exclusive bound `findSamples` expects.
function startOfNextUtcDay(date: string): Date {
	const start = startOfUtcDay(date);
	start.setUTCDate(start.getUTCDate() + 1);
	return start;
}

/** Find a page of the samples that `userId` may read. */
export async function findSamplesForUser(
	data: z.output<typeof findSamplesSchema>,
	userId: number,
): Promise<SampleSearchResult> {
	const { createdAfter, createdBefore, direction, sort, ...filters } = data;
	const actor = await resolveSampleActor(db, userId);

	return findSamples(
		db,
		{
			...filters,
			createdAfter: createdAfter ? startOfUtcDay(createdAfter) : null,
			createdBefore: createdBefore ? startOfNextUtcDay(createdBefore) : null,
			sort: { direction, field: sort ?? "createdAt" },
		},
		actor,
	);
}
