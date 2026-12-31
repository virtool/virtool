import type { Upload, UploadRunGroup } from "@virtool/contracts";
import { type Mock, vi } from "vitest";

/**
 * Mock handles for the `@server/uploads/functions` server-fn module. Wired in
 * globally from `tests/serverFnMocks.ts` so any test rendering a view that lists or
 * deletes uploads can stub them without per-file `vi.mock` boilerplate.
 *
 * Uploading itself is not a server function — it posts to the `/uploads` route
 * through an `XMLHttpRequest` wrapper in `@uploads/uploader` — so tests that
 * exercise uploading mock `@uploads/uploader` directly.
 */
export const uploadServerFnMocks = {
	cancelChunkedUploadFn: vi.fn(),
	deleteUploadFn: vi.fn(),
	finalizeChunkedUploadFn: vi.fn(),
	findUploadsFn: vi.fn(),
	getUploadFn: vi.fn(),
	initUploadFn: vi.fn(),
	retryUploadProcessingFn: vi.fn(),
};

/**
 * Sets up findUploads to resolve with a single page of the given uploads. Give
 * `runGroups` for a list that is grouped by run or limited to one.
 */
export function mockFindUploads(
	files: Upload[],
	runGroups: UploadRunGroup[] | null = null,
): Mock {
	uploadServerFnMocks.findUploadsFn.mockResolvedValue({
		items: files,
		foundCount: files.length,
		totalCount: files.length,
		page: 1,
		pageCount: 1,
		perPage: 25,
		runGroups,
	});
	return uploadServerFnMocks.findUploadsFn;
}
