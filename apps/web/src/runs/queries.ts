import { invalidateChange } from "@app/invalidate";
import { instrumentQueryKeys, runQueryKeys } from "@runs/keys";
import { samplesQueryKeys } from "@samples/keys";
import {
	findInstrumentsFn,
	updateInstrumentFn,
} from "@server/instruments/functions";
import {
	claimRunFn,
	findRunSamplesFn,
	findRunsFn,
	getRunFn,
	updateRunFn,
} from "@server/runs/functions";
import {
	keepPreviousData,
	queryOptions,
	useMutation,
	useQuery,
	useQueryClient,
	useSuspenseQuery,
} from "@tanstack/react-query";
import type {
	Instrument,
	Run,
	RunSampleSearchResult,
	RunSearchResult,
} from "@virtool/contracts";

/** Query options for a page of run search results. */
export function runsQueryOptions(
	page: number,
	perPage: number,
	term: string,
	instrumentIds: number[],
	technicianIds: number[],
) {
	return queryOptions<RunSearchResult, Error>({
		queryKey: runQueryKeys.list([
			page,
			perPage,
			term,
			instrumentIds,
			technicianIds,
		]),
		queryFn: () =>
			findRunsFn({
				data: { instrumentIds, page, perPage, technicianIds, term },
			}),
	});
}

/** Fetch a page of run search results, suspending until it resolves. */
export function useSuspenseRuns(
	page: number,
	perPage: number,
	term: string,
	instrumentIds: number[],
	technicianIds: number[],
) {
	return useSuspenseQuery(
		runsQueryOptions(page, perPage, term, instrumentIds, technicianIds),
	);
}

/** Query options for a single run. */
export function runQueryOptions(runId: number) {
	return queryOptions<Run, Error>({
		queryKey: runQueryKeys.detail(runId),
		queryFn: () => getRunFn({ data: { runId } }),
	});
}

/** Fetch a run. */
export function useFetchRun(runId: number) {
	return useQuery(runQueryOptions(runId));
}

/** Fetch a run, suspending until it resolves. */
export function useSuspenseRun(runId: number) {
	return useSuspenseQuery(runQueryOptions(runId));
}

/**
 * Fetch a page of the samples of a run that the user may read, with the number
 * that they may not.
 *
 * It is cached with the other sample lists, so a change to a sample refreshes
 * it.
 */
export function useListRunSamples(
	runId: number,
	page: number,
	perPage: number,
) {
	return useQuery<RunSampleSearchResult>({
		queryKey: samplesQueryKeys.list(["run", runId, page, perPage]),
		queryFn: () => findRunSamplesFn({ data: { runId, page, perPage } }),
		placeholderData: keepPreviousData,
	});
}

/** Fields that can be changed on a run. */
export type RunUpdate = {
	name?: string;
	technicianId?: number | null;
};

/** Initializes a mutator for updating a run. Callers show its error. */
export function useUpdateRun(runId: number) {
	const queryClient = useQueryClient();

	return useMutation<Run, Error, RunUpdate>({
		meta: { errorToast: false },
		mutationFn: (update) => updateRunFn({ data: { runId, ...update } }),
		onSuccess: () => {
			invalidateChange(queryClient, {
				domain: "runs",
				operation: "update",
				id: runId,
			});
		},
	});
}

/** Initializes a mutator that makes the user the technician of a run. */
export function useClaimRun(runId: number) {
	const queryClient = useQueryClient();

	return useMutation<Run, Error, void>({
		mutationFn: () => claimRunFn({ data: { runId } }),
		// Settled, not success: a claim that fails usually lost to another one, and
		// the run on screen is then out of date.
		onSettled: () => {
			invalidateChange(queryClient, {
				domain: "runs",
				operation: "update",
				id: runId,
			});
		},
	});
}

/** Query options for every instrument. */
export function instrumentsQueryOptions() {
	return queryOptions<Instrument[], Error>({
		queryKey: instrumentQueryKeys.lists(),
		queryFn: () => findInstrumentsFn(),
	});
}

/** Fetch every instrument. */
export function useFetchInstruments() {
	return useQuery(instrumentsQueryOptions());
}

/** Fetch every instrument, suspending until they resolve. */
export function useSuspenseInstruments() {
	return useSuspenseQuery(instrumentsQueryOptions());
}

/** Fields that can be changed on an instrument. */
export type InstrumentUpdate = {
	/** Replaces the owning groups. Only an administrator may send it. */
	groups?: number[];
	model: string;
	name: string;
};

/** Initializes a mutator for updating an instrument. Callers show its error. */
export function useUpdateInstrument(instrumentId: number) {
	const queryClient = useQueryClient();

	return useMutation<Instrument, Error, InstrumentUpdate>({
		meta: { errorToast: false },
		mutationFn: (update) =>
			updateInstrumentFn({ data: { instrumentId, ...update } }),
		onSuccess: () => {
			invalidateChange(queryClient, {
				domain: "instruments",
				operation: "update",
				id: instrumentId,
			});
		},
	});
}
