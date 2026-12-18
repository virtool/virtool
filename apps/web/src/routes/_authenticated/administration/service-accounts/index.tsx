import { createFileRoute } from "@tanstack/react-router";
import ServiceAccounts from "@users/components/ServiceAccounts";

export const Route = createFileRoute(
	"/_authenticated/administration/service-accounts/",
)({
	loader: async ({ context: { queryClient } }) => {
		const { serviceAccountsQueryOptions } = await import(
			"@users/serviceAccounts"
		);
		return queryClient.ensureQueryData(serviceAccountsQueryOptions());
	},
	component: ServiceAccounts,
});
