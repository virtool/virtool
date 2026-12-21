import { isRecentAuthenticationCancelled } from "@app/recentAuthentication";
import { toast } from "@base/Toast/useToast";
import type { MutationMeta } from "@tanstack/react-query";
import { CLIENT_ERROR_NAME, FORBIDDEN_ERROR_NAME } from "@virtool/contracts";
import { getAuthNextStep } from "@wall/authStep";

declare module "@tanstack/react-query" {
	// biome-ignore lint/style/useConsistentTypeDefinitions: module augmentation merges into TanStack Query's Register interface
	interface Register {
		mutationMeta: {
			/**
			 * Whether a failure raises the shared error toast. Set it to `false`
			 * when every caller shows the error itself, or when the mutation runs
			 * without the user asking for it.
			 */
			errorToast?: boolean;
		};
	}
}

const FALLBACK_MESSAGE = "Something went wrong. Please try again.";

const FORBIDDEN_MESSAGE = "You do not have permission to do that.";

/**
 * The message to show the user for a failed mutation, or `null` when the user
 * cancelled a recent-authentication challenge.
 *
 * Only a `ClientError` is shown as it is. It is the deliberate refusal — a name
 * conflict, a missing row — written to be read by the user. Anything else is
 * unexpected, and `ShallowErrorPlugin` carries its `message` across the
 * boundary verbatim, so rendering it would put a database or storage
 * diagnostic on screen.
 */
export function getMutationErrorMessage(error: unknown): string | null {
	if (isRecentAuthenticationCancelled(error)) {
		return null;
	}

	if (!(error instanceof Error)) {
		return FALLBACK_MESSAGE;
	}

	if (error.name === FORBIDDEN_ERROR_NAME) {
		return FORBIDDEN_MESSAGE;
	}

	if (error.name === CLIENT_ERROR_NAME && error.message) {
		return error.message;
	}

	return FALLBACK_MESSAGE;
}

/**
 * Show a failed mutation's error in a toast, unless the mutation shows its own.
 *
 * Wired into the mutation cache's `onError`, so that no action fails in
 * silence. It does nothing for an auth failure, which takes the user to a
 * wall, or for the user's cancel of a recent-authentication challenge.
 */
export function notifyMutationError(
	error: Error,
	meta: MutationMeta | undefined,
): void {
	if (meta?.errorToast === false || getAuthNextStep(error) !== null) {
		return;
	}

	const message = getMutationErrorMessage(error);

	if (message !== null) {
		toast({ variant: "destructive", description: message });
	}
}
