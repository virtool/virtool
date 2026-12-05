import {
	AnalysisNoReadyIndexError,
	AnalysisNotFoundError,
	AnalysisNotNuvsError,
	AnalysisReferenceArchivedError,
	AnalysisRelationNotFoundError,
	AnalysisRunningError,
	AnalysisSequenceNotFoundError,
} from "@virtool/data/analyses/data";
import { SampleNotFoundError } from "@virtool/data/samples/data";

/** The status and message an expected analysis failure is sent to the client as. */
type AnalysisErrorResponse = {
	status: number;
	message: string;
};

/**
 * Map an expected analysis failure to its response, or return `null` for an
 * unexpected error.
 *
 * Shared by the server functions and the REST routes so both transports answer
 * the same failure the same way. Anything unmapped — an unresolvable index, a
 * corrupt results blob, a missing HMM annotation — is a data-integrity failure
 * that must surface as a 500 and reach Sentry.
 */
export function getAnalysisErrorResponse(
	err: unknown,
): AnalysisErrorResponse | null {
	if (err instanceof AnalysisNotFoundError) {
		return { status: 404, message: "Analysis not found." };
	}
	if (err instanceof SampleNotFoundError) {
		return { status: 404, message: "Sample not found." };
	}
	if (err instanceof AnalysisSequenceNotFoundError) {
		return { status: 404, message: "Sequence not found." };
	}
	if (
		err instanceof AnalysisRunningError ||
		err instanceof AnalysisNotNuvsError ||
		err instanceof AnalysisRelationNotFoundError ||
		err instanceof AnalysisReferenceArchivedError ||
		err instanceof AnalysisNoReadyIndexError
	) {
		return { status: 409, message: err.message };
	}
	return null;
}
