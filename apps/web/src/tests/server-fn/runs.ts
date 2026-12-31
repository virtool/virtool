import type { Run, RunMinimal, SampleMinimal } from "@virtool/contracts";
import { type Mock, vi } from "vitest";

/**
 * Mock handles for the `@server/runs/functions` server-fn module, wired in
 * globally from `tests/serverFnMocks.ts`.
 */
export const runServerFnMocks = {
	claimRunFn: vi.fn(),
	findRunSamplesFn: vi.fn(),
	findRunsFn: vi.fn(),
	getRunFn: vi.fn(),
	updateRunFn: vi.fn(),
};

function toPage<T>(items: T[]) {
	return {
		foundCount: items.length,
		items,
		page: 1,
		pageCount: 1,
		perPage: 25,
		totalCount: items.length,
	};
}

/**
 * Sets up findRuns to resolve with a single page of the given runs, out of a
 * total that also counts the runs that the filters leave out.
 */
export function mockFindRuns(
	runs: RunMinimal[],
	totalCount = runs.length,
): Mock {
	runServerFnMocks.findRunsFn.mockResolvedValue({
		...toPage(runs),
		totalCount,
	});
	return runServerFnMocks.findRunsFn;
}

/** Sets up getRun to resolve with the given run. */
export function mockGetRun(run: Run): Mock {
	runServerFnMocks.getRunFn.mockResolvedValue(run);
	return runServerFnMocks.getRunFn;
}

/**
 * Sets up findRunSamples to resolve with a single page of the given samples and
 * the number of samples that the user can't read.
 */
export function mockFindRunSamples(
	samples: SampleMinimal[],
	unreadableCount = 0,
): Mock {
	runServerFnMocks.findRunSamplesFn.mockResolvedValue({
		...toPage(samples),
		unreadableCount,
	});
	return runServerFnMocks.findRunSamplesFn;
}

/** Sets up updateRun to resolve with the given run. */
export function mockUpdateRun(run: Run): Mock {
	runServerFnMocks.updateRunFn.mockResolvedValue(run);
	return runServerFnMocks.updateRunFn;
}

/** Sets up claimRun to resolve with the given run. */
export function mockClaimRun(run: Run): Mock {
	runServerFnMocks.claimRunFn.mockResolvedValue(run);
	return runServerFnMocks.claimRunFn;
}
