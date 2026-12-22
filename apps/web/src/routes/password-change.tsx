import { safeRedirect } from "@server/auth/redirect";
import type { SearchSchemaInput } from "@tanstack/react-router";
import { createFileRoute, redirect } from "@tanstack/react-router";
import PasswordChange from "@wall/components/PasswordChange";

type PasswordChangeSearch = {
	redirect?: string;
};

function validateSearch(
	input: Partial<PasswordChangeSearch> & SearchSchemaInput,
): PasswordChangeSearch {
	return {
		redirect: safeRedirect(input.redirect),
	};
}

export const Route = createFileRoute("/password-change")({
	validateSearch,
	beforeLoad: async ({ context, search }) => {
		const { getAuthNextStepRoute, resolveAuthNextStep } = await import(
			"@wall/nextStep"
		);
		const step = await resolveAuthNextStep(context.queryClient);
		if (step.type !== "password_change") {
			throw redirect({
				...getAuthNextStepRoute(step, search.redirect),
				replace: true,
			});
		}
	},
	loader: async ({ context }) => {
		const { passwordPolicyQueryOptions } = await import(
			"@administration/passwordPolicy"
		);
		return context.queryClient.prefetchQuery(passwordPolicyQueryOptions());
	},
	component: PasswordChange,
});
