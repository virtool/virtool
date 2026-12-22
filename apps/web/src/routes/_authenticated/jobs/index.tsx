import { DEFAULT_PER_PAGE, type Paginated, paginated } from "@app/pagination";
import { numberArray, oneOfArray } from "@app/searchParams";
import JobsList from "@jobs/components/JobList";
import type { SearchSchemaInput } from "@tanstack/react-router";
import { createFileRoute } from "@tanstack/react-router";
import type { JobState } from "@virtool/contracts";

const jobStates = [
	"cancelled",
	"failed",
	"pending",
	"running",
	"succeeded",
] as const satisfies ReadonlyArray<JobState>;

const initialState: JobState[] = ["pending", "running"];

/** Search params for the jobs list. */
type JobsSearch = Paginated & {
	state: JobState[];
	users: number[];
};

function validateJobsSearch(
	input: Partial<JobsSearch> & SearchSchemaInput,
): JobsSearch {
	return {
		...paginated(input),
		state: oneOfArray(input.state, jobStates, initialState),
		users: numberArray(input.users, []),
	};
}

export const Route = createFileRoute("/_authenticated/jobs/")({
	validateSearch: validateJobsSearch,
	loaderDeps: ({ search: { page, state, users } }) => ({ page, state, users }),
	loader: async ({
		context: { queryClient },
		deps: { page, state, users },
	}) => {
		const { jobsQueryOptions } = await import("@jobs/queries");
		await queryClient.ensureQueryData(
			jobsQueryOptions(page, DEFAULT_PER_PAGE, state, users),
		);
	},
	component: JobsRoute,
});

function JobsRoute() {
	const search = Route.useSearch();
	const navigate = Route.useNavigate();

	return (
		<JobsList
			page={search.page}
			states={search.state}
			users={search.users}
			setSearch={(next) => navigate({ search: { ...search, ...next } })}
		/>
	);
}
