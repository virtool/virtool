import { createFileRoute } from "@tanstack/react-router";
import ServiceAccountDetail from "@users/components/ServiceAccountDetail";

export const Route = createFileRoute(
	"/_authenticated/administration/service-accounts/$userId",
)({
	loader: async ({ context: { queryClient }, params: { userId } }) => {
		const { serviceAccountQueryOptions } = await import(
			"@users/serviceAccounts"
		);
		return queryClient.ensureQueryData(
			serviceAccountQueryOptions(Number(userId)),
		);
	},
	component: RouteComponent,
});

function RouteComponent() {
	const { userId } = Route.useParams();
	return <ServiceAccountDetail userId={Number(userId)} />;
}
