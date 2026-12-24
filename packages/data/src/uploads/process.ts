import { setTimeout as delay } from "node:timers/promises";
import type { UploadHeader } from "@virtool/contracts";
import type { Logger } from "@virtool/logger";
import type { StorageBackend } from "@virtool/storage";
import type { Db } from "../db/pg";
import type { UploadRow } from "../db/schema/uploads";
import { withTimeout } from "../db/timeout";
import { upsertInstrumentAndRun } from "../runs/data";
import {
	completeUploadProcessing,
	failUploadProcessing,
	pickProcessingUpload,
} from "./data";
import { readIlluminaHeader, UploadCorruptError } from "./header";

/** The longest one attempt to read the start of an object may take. */
const READ_TIMEOUT_MS = 60_000;

/** How long to wait before each new attempt to read from storage. */
const RETRY_DELAYS_MS = [1_000, 5_000];

/** Shown to users when processing fails for no fault of the file. */
const PROCESSING_ERROR = "The file could not be processed.";

/** Options accepted by {@link processUploads}. */
export type ProcessUploadsOptions = {
	/** Defaults to {@link RETRY_DELAYS_MS}. For tests. */
	retryDelaysMs?: readonly number[];
	signal: AbortSignal;
};

/**
 * Process uploads until none need it, making each one ready or failed.
 *
 * A reads upload has its first FASTQ header recorded, and the instrument and run
 * it names are created if they are new. The run exists before the upload is
 * ready, so a sample created from the upload always finds it. A format this
 * doesn't recognise is not a failure. The other upload types need no work.
 *
 * A failure only affects its own upload. Safe to run more than once at the same
 * time. An upload that is interrupted stays `processing` for the next run.
 */
export async function processUploads(
	db: Db,
	storage: StorageBackend,
	logger: Logger,
	options: ProcessUploadsOptions,
): Promise<void> {
	while (true) {
		options.signal.throwIfAborted();

		const upload = await pickProcessingUpload(db);

		if (!upload) {
			return;
		}

		try {
			await processUpload(db, storage, logger, upload, options);
		} catch (err) {
			options.signal.throwIfAborted();

			if (err instanceof UploadCorruptError) {
				logger.info({ err, uploadId: upload.id }, "failed a corrupt upload");
			} else {
				logger.error({ err, uploadId: upload.id }, "failed to process upload");
			}

			await failUploadProcessing(
				db,
				upload.id,
				err instanceof UploadCorruptError
					? "The file is damaged and can't be decompressed."
					: PROCESSING_ERROR,
			);
		}
	}
}

async function processUpload(
	db: Db,
	storage: StorageBackend,
	logger: Logger,
	upload: UploadRow,
	options: ProcessUploadsOptions,
): Promise<void> {
	const header =
		upload.type === "reads" && upload.storageKey !== null
			? await readHeaderWithRetries(
					storage,
					upload.storageKey,
					logger.child({ uploadId: upload.id }),
					options,
				)
			: null;

	options.signal.throwIfAborted();

	if (header) {
		await upsertInstrumentAndRun(db, header, upload.userId);
	}

	await completeUploadProcessing(db, upload.id, header);
}

async function readHeaderWithRetries(
	storage: StorageBackend,
	key: string,
	logger: Logger,
	{ retryDelaysMs = RETRY_DELAYS_MS, signal }: ProcessUploadsOptions,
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

			logger.warn({ err }, "retrying a failed read of an upload");
			await delay(retryDelay, undefined, { signal });
		}
	}

	return withTimeout(readIlluminaHeader(storage, key), READ_TIMEOUT_MS);
}
