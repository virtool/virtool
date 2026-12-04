import type { Sample, SampleCreateRequest } from "@virtool/contracts";
import {
	checkSampleRight,
	createSample,
	resolveSampleActor,
	type SampleRight,
} from "@virtool/data/samples/data";
import { db } from "../composition";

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
