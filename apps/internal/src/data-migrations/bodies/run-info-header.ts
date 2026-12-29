import { setTimeout as delay } from "node:timers/promises";
import { gunzipSync, constants as zlibConstants } from "node:zlib";
import {
	COMPRESSION_MAGIC_LENGTH,
	detectCompression,
} from "@virtool/archive/compression";
import {
	type IlluminaHeader,
	parseIlluminaHeader,
} from "@virtool/bio/illumina";
import type { Logger } from "@virtool/logger";
import { type StorageBackend, StorageKeyNotFoundError } from "@virtool/storage";
import unbzip2 from "unbzip2-stream";

/** Far more than one header needs, and small enough to inflate in one call. */
const PREFIX_LENGTH = 16 * 1024;

/**
 * Nothing in a bzip2 block can be read until all of it is present. The decoder
 * waits for 925 kB, the most that a block of the largest size can take.
 */
const BZIP2_PREFIX_LENGTH = 1024 * 1024;

/** The `integer` range of the columns that hold the run number and lane. */
const MAX_INTEGER = 2 ** 31 - 1;

/** The longest one attempt to read the start of an object may take. */
const READ_TIMEOUT_MS = 60_000;

/** How long to wait before each new attempt to read from storage. */
const RETRY_DELAYS_MS = [1_000, 5_000];

/** Thrown when a gzip or bzip2 file cannot be decompressed. */
class CorruptFileError extends Error {}

/** The start of an object, and whether that is all of it. */
type Prefix = {
	bytes: Buffer;
	isComplete: boolean;
};

/**
 * Read the first Illumina header of a stored reads file, or `null` if it has
 * none or the file is corrupt or missing. Any other storage failure is retried,
 * then thrown.
 *
 * Frozen for `run_info@1`, with the rules that detected the runs of new uploads
 * at the time.
 */
export async function readStoredHeader(
	storage: StorageBackend,
	key: string,
	logger: Logger,
	signal: AbortSignal,
): Promise<IlluminaHeader | null> {
	for (let attempt = 0; ; attempt += 1) {
		try {
			return await withReadTimeout(readIlluminaHeader(storage, key));
		} catch (err) {
			if (
				err instanceof CorruptFileError ||
				err instanceof StorageKeyNotFoundError
			) {
				logger.warn({ err, key }, "skipped an unreadable reads file");
				return null;
			}

			const retryDelay = RETRY_DELAYS_MS[attempt];

			if (retryDelay === undefined) {
				throw err;
			}

			logger.warn({ err, key }, "retrying a failed read of a reads file");
			await delay(retryDelay, undefined, { signal });
		}
	}
}

async function withReadTimeout<T>(promise: Promise<T>): Promise<T> {
	const controller = new AbortController();

	try {
		return await Promise.race([
			promise,
			delay(READ_TIMEOUT_MS, undefined, { signal: controller.signal }).then(
				() => {
					throw new Error(`timed out after ${READ_TIMEOUT_MS}ms`);
				},
			),
		]);
	} finally {
		controller.abort();
	}
}

/**
 * Read the first FASTQ header of the object at `key`, which may be plain text,
 * gzip, or bzip2. Only the start of the object is read.
 *
 * Returns `null` if the first line is not a CASAVA 1.8+ Illumina header. Throws
 * {@link CorruptFileError} if the object cannot be decompressed. Any other
 * error came from storage.
 */
async function readIlluminaHeader(
	storage: StorageBackend,
	key: string,
): Promise<IlluminaHeader | null> {
	const header = parseIlluminaHeader(
		getFirstLine(decompressPrefix(await readPrefix(storage, key))),
	);

	if (
		header === null ||
		header.runNumber > MAX_INTEGER ||
		header.lane > MAX_INTEGER
	) {
		return null;
	}

	return header;
}

async function readPrefix(
	storage: StorageBackend,
	key: string,
): Promise<Prefix> {
	const chunks: Uint8Array[] = [];
	let length = 0;
	let target = COMPRESSION_MAGIC_LENGTH;

	for await (const chunk of storage.read(key)) {
		const hadMagic = length >= COMPRESSION_MAGIC_LENGTH;

		chunks.push(chunk);
		length += chunk.byteLength;

		if (!hadMagic && length >= COMPRESSION_MAGIC_LENGTH) {
			target =
				detectCompression(Buffer.concat(chunks)) === "bzip2"
					? BZIP2_PREFIX_LENGTH
					: PREFIX_LENGTH;
		}

		if (length >= target) {
			return {
				bytes: Buffer.concat(chunks).subarray(0, target),
				isComplete: false,
			};
		}
	}

	return { bytes: Buffer.concat(chunks), isComplete: true };
}

function decompressPrefix({ bytes, isComplete }: Prefix): Buffer {
	try {
		switch (detectCompression(bytes)) {
			case "gzip":
				// Without the sync flush, input that stops mid-stream is an error.
				return gunzipSync(bytes, { finishFlush: zlibConstants.Z_SYNC_FLUSH });
			case "bzip2":
				return decompressBzip2Prefix(bytes, isComplete);
			default:
				return bytes;
		}
	} catch (err) {
		throw new CorruptFileError("cannot decompress the file", { cause: err });
	}
}

/** The decoder does all of its work, and emits, inside `write` and `end`. */
function decompressBzip2Prefix(bytes: Buffer, isComplete: boolean): Buffer {
	const chunks: Buffer[] = [];
	let error: Error | undefined;

	const decoder = unbzip2();
	decoder.on("data", (chunk: Buffer) => chunks.push(chunk));
	decoder.on("error", (err: Error) => {
		error = err;
	});
	decoder.write(bytes);

	if (isComplete) {
		decoder.end();
	}

	// An error after the first block does not matter: that block has the header.
	if (error && chunks.length === 0) {
		throw error;
	}

	return Buffer.concat(chunks);
}

function getFirstLine(text: Buffer): string {
	const end = text.indexOf("\n");
	return text.toString("latin1", 0, end === -1 ? text.length : end);
}
