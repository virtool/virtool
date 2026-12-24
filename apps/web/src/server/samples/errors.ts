import {
	SampleFileDuplicateError,
	SampleGroupNotFoundError,
	SampleGroupRequiredError,
	SampleInstrumentForbiddenError,
	SampleLabelsNotFoundError,
	SampleNameConflictError,
	SampleNotFoundError,
	SampleSubtractionsNotFoundError,
} from "@virtool/data/samples/data";
import {
	UploadNotFoundError,
	UploadNotReadyError,
	UploadReservedError,
} from "@virtool/data/uploads/data";

/** The status and message an expected sample failure is sent to the client as. */
type SampleErrorResponse = {
	status: number;
	message: string;
};

/**
 * Map an expected sample failure to its response, or return `null` for an
 * unexpected error.
 *
 * Shared by the server functions and the REST routes so both transports answer
 * the same failure the same way.
 */
export function getSampleErrorResponse(
	err: unknown,
): SampleErrorResponse | null {
	if (err instanceof SampleNotFoundError) {
		return { status: 404, message: "Sample not found." };
	}
	if (err instanceof SampleInstrumentForbiddenError) {
		return {
			status: 403,
			message:
				"Only members of the groups that own the instrument can create samples from its files.",
		};
	}
	if (err instanceof SampleNameConflictError) {
		return { status: 400, message: "Sample name is already in use." };
	}
	if (
		err instanceof SampleLabelsNotFoundError ||
		err instanceof SampleSubtractionsNotFoundError ||
		err instanceof SampleGroupNotFoundError ||
		err instanceof SampleGroupRequiredError ||
		err instanceof SampleFileDuplicateError
	) {
		return { status: 400, message: err.message };
	}
	if (err instanceof UploadNotFoundError) {
		return { status: 400, message: "File does not exist." };
	}
	if (err instanceof UploadNotReadyError) {
		return { status: 409, message: err.message };
	}
	if (err instanceof UploadReservedError) {
		return { status: 400, message: "File is already reserved." };
	}
	return null;
}
