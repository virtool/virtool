import type { Analysis, AnalysisCreateRequest } from "@virtool/contracts";
import {
	AnalysisRelationNotFoundError,
	createAnalysis,
	getAnalysisSampleRights,
} from "@virtool/data/analyses/data";
import {
	checkSampleRight,
	getSampleOwnerId,
	hasSampleRight,
	resolveSampleActor,
	SampleNotFoundError,
	type SampleRight,
} from "@virtool/data/samples/data";
import { ForbiddenError } from "../auth/middleware";
import { db } from "../composition";
import { isReferenceVisible } from "../references/visibility";

/**
 * Whether a user holds every named right on an analysis.
 *
 * An analysis's visibility is entirely its parent sample's. The rights are
 * independent — a sample can be world-writable without being world-readable —
 * so a check for both can't be reduced to one. A nonexistent analysis returns
 * `true`, so the subsequent fetch surfaces a 404 rather than a misleading 403.
 */
export async function hasAnalysisRights(
	analysisId: number,
	userId: number,
	rights: SampleRight[],
): Promise<boolean> {
	const row = await getAnalysisSampleRights(db, analysisId);

	if (row === null) {
		return true;
	}

	const actor = await resolveSampleActor(db, userId);

	return rights.every((right) => hasSampleRight(row, actor, right));
}

/**
 * Start an analysis of a sample for `userId`, after checking that the user may
 * write to the sample and see the reference.
 *
 * Throws `SampleNotFoundError` for a missing sample and `ForbiddenError` when
 * the user lacks the sample's write right. A reference the user can't see is
 * refused as if it didn't exist.
 */
export async function createAnalysisForUser(
	sampleId: number,
	data: AnalysisCreateRequest,
	userId: number,
): Promise<Analysis> {
	if ((await getSampleOwnerId(db, sampleId)) === null) {
		throw new SampleNotFoundError();
	}

	const actor = await resolveSampleActor(db, userId);

	if (!(await checkSampleRight(db, sampleId, actor, "write"))) {
		throw new ForbiddenError();
	}

	if (!(await isReferenceVisible(data.refId, userId))) {
		throw new AnalysisRelationNotFoundError("Reference does not exist");
	}

	return createAnalysis(db, {
		sampleId,
		referenceId: data.refId,
		subtractionIds: data.subtractionIds,
		workflow: data.workflow,
		userId,
	});
}
