import { type Paginated, paginated } from "@app/pagination";
import { getErrorStatus } from "@app/queryErrors";
import RunDetail from "@runs/components/RunDetail";
import type { SearchSchemaInput } from "@tanstack/react-router";
import {
	createFileRoute,
	notFound,
	stripSearchParams,
} from "@tanstack/react-router";

function validateRunSearch(
	input: Partial<Paginated> & SearchSchemaInput,
): Paginated {
	return paginated(input);
}

export const Route = createFileRoute("/_authenticated/runs/$runId")({
	validateSearch: validateRunSearch,
	search: { middlewares: [stripSearchParams({ page: 1 })] },
	loader: async ({ context: { queryClient }, params }) => {
		const runId = Number(params.runId);
		if (!Number.isInteger(runId)) {
			throw notFound();
		}

		const { runQueryOptions } = await import("@runs/queries");

		try {
			await queryClient.ensureQueryData(runQueryOptions(runId));
		} catch (error) {
			if (getErrorStatus(error) === 404) {
				throw notFound();
			}
			throw error;
		}
	},
	component: RunRoute,
});

function RunRoute() {
	const { runId } = Route.useParams();
	const { page } = Route.useSearch();
	const navigate = Route.useNavigate();

	return (
		<RunDetail
			page={page}
			runId={Number(runId)}
			setPage={(page) => navigate({ search: { page } })}
		/>
	);
}
