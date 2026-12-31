import { DEFAULT_PER_PAGE, type Paginated, paginated } from "@app/pagination";
import { rowIdOptional, str } from "@app/searchParams";
import RunList from "@runs/components/RunList";
import type { SearchSchemaInput } from "@tanstack/react-router";
import { createFileRoute, stripSearchParams } from "@tanstack/react-router";

/** Search params for this route. */
type RunsSearch = Paginated & {
	/** The id of the instrument the list is limited to */
	instrument?: number;
	term: string;
};

function validateRunsSearch(
	input: Partial<RunsSearch> & SearchSchemaInput,
): RunsSearch {
	return {
		...paginated(input),
		instrument: rowIdOptional(input.instrument),
		term: str(input.term, ""),
	};
}

export const Route = createFileRoute("/_authenticated/runs/")({
	validateSearch: validateRunsSearch,
	search: { middlewares: [stripSearchParams({ page: 1, term: "" })] },
	loaderDeps: ({ search: { instrument, page, term } }) => ({
		instrument,
		page,
		term,
	}),
	loader: async ({
		context: { queryClient },
		deps: { instrument, page, term },
	}) => {
		const { runsQueryOptions } = await import("@runs/queries");
		await queryClient.ensureQueryData(
			runsQueryOptions(page, DEFAULT_PER_PAGE, term, instrument),
		);
	},
	component: RunsRoute,
});

function RunsRoute() {
	const search = Route.useSearch();
	const navigate = Route.useNavigate();

	return (
		<RunList
			instrumentId={search.instrument}
			page={search.page}
			setSearch={(next, options) =>
				navigate({
					search: { ...search, ...next },
					replace: options?.replace,
				})
			}
			term={search.term}
		/>
	);
}
