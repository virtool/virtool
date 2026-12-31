import { DEFAULT_PER_PAGE, type Paginated, paginated } from "@app/pagination";
import { numberArray, str } from "@app/searchParams";
import RunList from "@runs/components/RunList";
import type { SearchSchemaInput } from "@tanstack/react-router";
import { createFileRoute, stripSearchParams } from "@tanstack/react-router";

/** Search params for this route. */
type RunsSearch = Paginated & {
	/** The ids of the instruments the list is limited to */
	instrument: number[];
	term: string;
	/** The ids of the technicians the list is limited to */
	users: number[];
};

function validateRunsSearch(
	input: Partial<RunsSearch> & SearchSchemaInput,
): RunsSearch {
	return {
		...paginated(input),
		instrument: numberArray(input.instrument, []),
		term: str(input.term, ""),
		users: numberArray(input.users, []),
	};
}

export const Route = createFileRoute("/_authenticated/runs/")({
	validateSearch: validateRunsSearch,
	search: {
		middlewares: [
			stripSearchParams({ instrument: [], page: 1, term: "", users: [] }),
		],
	},
	loaderDeps: ({ search: { instrument, page, term, users } }) => ({
		instrument,
		page,
		term,
		users,
	}),
	loader: async ({
		context: { queryClient },
		deps: { instrument, page, term, users },
	}) => {
		const { runsQueryOptions } = await import("@runs/queries");
		await queryClient.ensureQueryData(
			runsQueryOptions(page, DEFAULT_PER_PAGE, term, instrument, users),
		);
	},
	component: RunsRoute,
});

function RunsRoute() {
	const search = Route.useSearch();
	const navigate = Route.useNavigate();

	return (
		<RunList
			instrumentIds={search.instrument}
			page={search.page}
			setSearch={(next, options) =>
				navigate({
					search: { ...search, ...next },
					replace: options?.replace,
				})
			}
			term={search.term}
			userIds={search.users}
		/>
	);
}
