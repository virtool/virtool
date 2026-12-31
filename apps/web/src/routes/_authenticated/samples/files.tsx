import { num } from "@app/searchParams";
import LoadingPlaceholder from "@base/LoadingPlaceholder";
import QueryError from "@base/QueryError";
import { useFetchLabels } from "@labels/queries";
import SampleFileManager from "@samples/components/SampleFileManager";
import type { SearchSchemaInput } from "@tanstack/react-router";
import { createFileRoute, stripSearchParams } from "@tanstack/react-router";
import {
	UPLOADS_SEARCH_DEFAULTS,
	type UploadsSearch,
	uploadsSearch,
} from "@uploads/search";

type SampleFilesSearch = UploadsSearch & {
	/** The id of the run the list is limited to */
	run?: number;
};

function validateSampleFilesSearch(
	input: Partial<SampleFilesSearch> & SearchSchemaInput,
): SampleFilesSearch {
	const run = num(input.run, 0);

	return {
		...uploadsSearch(input),
		run: Number.isInteger(run) && run > 0 ? run : undefined,
	};
}

export const Route = createFileRoute("/_authenticated/samples/files")({
	validateSearch: validateSampleFilesSearch,
	// `validateSearch` puts every default back on the way in, so dropping them on
	// the way out keeps a shared link down to the params its sender changed.
	search: { middlewares: [stripSearchParams(UPLOADS_SEARCH_DEFAULTS)] },
	component: SampleFilesRoute,
});

function SampleFilesRoute() {
	const search = Route.useSearch();
	const navigate = Route.useNavigate();
	const { data: labels, isPending, isError } = useFetchLabels();

	if (isError && !labels) {
		return <QueryError noun="labels" />;
	}

	if (isPending) {
		return <LoadingPlaceholder />;
	}

	return (
		<SampleFileManager
			direction={search.direction}
			labels={labels}
			onClearRun={() =>
				navigate({ search: { ...search, page: 1, run: undefined } })
			}
			page={search.page}
			runId={search.run}
			setPage={(page) => navigate({ search: { ...search, page } })}
			setSort={(sort, direction) =>
				navigate({ search: { ...search, direction, page: 1, sort } })
			}
			sort={search.sort}
		/>
	);
}
