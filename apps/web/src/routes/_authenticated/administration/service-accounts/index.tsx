import { oneOf } from "@app/searchParams";
import {
	createFileRoute,
	type SearchSchemaInput,
} from "@tanstack/react-router";
import ServiceAccounts from "@users/components/ServiceAccounts";
import { SORT_DIRECTIONS, type SortDirection } from "@virtool/contracts";

type ServiceAccountsSearch = {
	direction: SortDirection;
};

function validateServiceAccountsSearch(
	input: Partial<ServiceAccountsSearch> & SearchSchemaInput,
): ServiceAccountsSearch {
	return { direction: oneOf(input.direction, SORT_DIRECTIONS, "ascending") };
}

export const Route = createFileRoute(
	"/_authenticated/administration/service-accounts/",
)({
	validateSearch: validateServiceAccountsSearch,
	loader: async ({ context: { queryClient } }) => {
		const { serviceAccountsQueryOptions } = await import(
			"@users/serviceAccounts"
		);
		return queryClient.ensureQueryData(serviceAccountsQueryOptions());
	},
	component: RouteComponent,
});

function RouteComponent() {
	const { direction } = Route.useSearch();
	const navigate = Route.useNavigate();

	return (
		<ServiceAccounts
			direction={direction}
			setDirection={(direction) => navigate({ search: { direction } })}
		/>
	);
}
