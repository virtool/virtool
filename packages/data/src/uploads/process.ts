import { setTimeout as delay } from "node:timers/promises";
import type { UploadHeader } from "@virtool/contracts";
import type { Logger } from "@virtool/logger";
import type { StorageBackend } from "@virtool/storage";
import type { Db } from "../db/pg";
import { withTimeout } from "../db/timeout";
import { upsertInstrumentAndRun } from "../runs/data";
import {
	completeUploadProcessing,
	failUploadProcessing,
	getHeldUpload,
} from "./data";
import { readIlluminaHeader, UploadCorruptError } from "./header";

/** The longest one attempt to read the start of an object may take. */
const READ_TIMEOUT_MS = 60_000;

/** How long to wait before each new attempt to read from storage. */
const RETRY_DELAYS_MS = [1_000, 5_000];

/** What {@link processUpload} needs. */
export type ProcessUploadOptions = {
	/** Defaults to {@link RETRY_DELAYS_MS}. For tests. */
	retryDelaysMs?: readonly number[];
	signal: AbortSignal;
	taskId: number;
	uploadId: number;
};

/**
 * Check a finalized upload and make it ready.
 *
 * A reads upload has its first FASTQ header recorded, and the instrument and run
 * it names are created if they are new. The run exists before the upload is
 * ready, so a sample created from the upload always finds it. A format this
 * doesn't recognise is not a failure. The other upload types need no work.
 *
 * A file that can't be decompressed fails the upload. Any other failure throws,
 * and the caller must fail the upload. Safe to repeat for the same task, and
 * does nothing once the task no longer holds the upload.
 */
export async function processUpload(
	db: Db,
	storage: StorageBackend,
	logger: Logger,
	options: ProcessUploadOptions,
): Promise<void> {
	const { taskId, uploadId } = options;

	const upload = await getHeldUpload(db, uploadId, taskId);

	if (!upload) {
		logger.info({ uploadId }, "skipped an upload the task does not hold");
		return;
	}

	let header: UploadHeader | null = null;

	if (upload.type === "reads" && upload.storageKey !== null) {
		try {
			header = await readHeaderWithRetries(
				storage,
				upload.storageKey,
				logger,
				options,
			);
		} catch (err) {
			if (err instanceof UploadCorruptError) {
				logger.info({ err, uploadId }, "failed a corrupt upload");
				await failUploadProcessing(
					db,
					uploadId,
					taskId,
					"The file is damaged and can't be decompressed.",
				);
				return;
			}
			throw err;
		}
	}

	options.signal.throwIfAborted();

	if (header) {
		await upsertInstrumentAndRun(db, header, upload.userId);
	}

	await completeUploadProcessing(db, uploadId, taskId, header);
}

async function readHeaderWithRetries(
	storage: StorageBackend,
	key: string,
	logger: Logger,
	{ retryDelaysMs = RETRY_DELAYS_MS, signal, uploadId }: ProcessUploadOptions,
): Promise<UploadHeader | null> {
	for (const retryDelay of retryDelaysMs) {
		try {
			return await withTimeout(
				readIlluminaHeader(storage, key),
				READ_TIMEOUT_MS,
			);
		} catch (err) {
			if (err instanceof UploadCorruptError) {
				throw err;
			}

			logger.warn({ err, uploadId }, "retrying a failed read of an upload");
			await delay(retryDelay, undefined, { signal });
		}
	}

	return withTimeout(readIlluminaHeader(storage, key), READ_TIMEOUT_MS);
}
