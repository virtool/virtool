import {
	getMutationErrorMessage,
	notifyMutationError,
} from "@app/mutationErrors";
import { toast } from "@base/Toast/useToast";
import {
	CLIENT_ERROR_NAME,
	FORBIDDEN_ERROR_NAME,
	UNAUTHORIZED_ERROR_NAME,
} from "@virtool/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@base/Toast/useToast", () => ({ toast: vi.fn() }));

function namedError(name: string, message: string): Error {
	const error = new Error(message);
	error.name = name;
	return error;
}

const fallback = "Something went wrong. Please try again.";

describe("getMutationErrorMessage()", () => {
	it.each<[string, unknown, string | null]>([
		[
			"show a client error's message",
			namedError(CLIENT_ERROR_NAME, "Cannot delete this."),
			"Cannot delete this.",
		],
		[
			"fall back when a client error carries no message",
			namedError(CLIENT_ERROR_NAME, ""),
			fallback,
		],
		[
			"explain a missing permission",
			namedError(FORBIDDEN_ERROR_NAME, "Forbidden"),
			"You do not have permission to do that.",
		],
		// Anything but a `ClientError` may carry a database or storage diagnostic.
		[
			"hide an unexpected error's message",
			new Error(
				'duplicate key value violates unique constraint "samples_pkey"',
			),
			fallback,
		],
		["fall back for a value that is not an error", "nope", fallback],
		[
			"say nothing when recent authentication is cancelled",
			namedError("RecentAuthenticationCancelled", "Cancelled."),
			null,
		],
	])("should %s", (_, error, expected) => {
		expect(getMutationErrorMessage(error)).toBe(expected);
	});
});

describe("notifyMutationError()", () => {
	beforeEach(() => {
		vi.mocked(toast).mockClear();
	});

	it("should show the error in a toast", () => {
		notifyMutationError(
			namedError(CLIENT_ERROR_NAME, "Name already exists."),
			undefined,
		);

		expect(toast).toHaveBeenCalledWith({
			variant: "destructive",
			description: "Name already exists.",
		});
	});

	it.each<[string, Error, { errorToast?: boolean } | undefined]>([
		[
			"a mutation that shows its own error",
			namedError(CLIENT_ERROR_NAME, "Name already exists."),
			{ errorToast: false },
		],
		[
			"an auth failure, which leaves for a wall",
			namedError(UNAUTHORIZED_ERROR_NAME, "Unauthorized"),
			undefined,
		],
		[
			"a cancelled recent-authentication challenge",
			namedError("RecentAuthenticationCancelled", "Cancelled."),
			undefined,
		],
	])("should stay silent for %s", (_, error, meta) => {
		notifyMutationError(error, meta);

		expect(toast).not.toHaveBeenCalled();
	});
});
