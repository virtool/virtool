import { z } from "zod";
import type { InstrumentNested, RunNested } from "./runs";
import type { SearchResult } from "./search";
import type { UserNested } from "./users";

/** The columns an upload list can be sorted by. */
export const UPLOAD_SORT_FIELDS = [
	"createdAt",
	"name",
	"size",
	"user",
] as const;

/** A column an upload list can be sorted by. */
export type UploadSortField = (typeof UPLOAD_SORT_FIELDS)[number];

/** The kinds of file that can be uploaded. */
export const UPLOAD_TYPES = ["reference", "reads", "subtraction"] as const;

/** What a given upload holds, and therefore which pickers offer it. */
export type UploadType = (typeof UPLOAD_TYPES)[number];

/**
 * The stage an upload has reached between its reservation and its use.
 *
 * - `uploading`: its bytes are not all in storage.
 * - `processing`: a task is checking the file.
 * - `ready`: other resources can be created from it.
 * - `failed`: the file could not be processed. Processing can be tried again.
 */
export type UploadState = "failed" | "processing" | "ready" | "uploading";

/** The run identity read from the first FASTQ header of a reads upload. */
export type UploadHeader = {
	/** The flowcell id */
	flowcell: string;

	/** The serial number of the instrument */
	instrument: string;

	/** The flowcell lane the first record came from */
	lane: number;

	/** The mate the file holds, or null when the header omits it */
	readSide: 1 | 2 | null;

	/** The instrument's run counter */
	runNumber: number;
};

/**
 * An upload as returned to the client. `name_on_disk` is internal and never
 * exposed.
 *
 * **Every timestamp is nullable, because its column is.** They are populated in
 * practice, but that is not an invariant this schema enforces, and a row
 * migrated from before a column existed carries null regardless. Typing them
 * non-null previously forced the mapper to substitute an epoch date, which
 * renders as a plausible-looking timestamp half a century ago rather than as
 * the absence it is.
 */
export type Upload = {
	id: number;
	createdAt: Date | null;

	/** Why processing failed, or null unless the state is `failed` */
	error: string | null;

	/** Null until the file is processed, or when it has no Illumina header */
	header: UploadHeader | null;

	name: string;

	/** The run the header identifies */
	run: RunNested | null;

	size: number;
	state: UploadState;
	type: string;
	uploadedAt: Date | null;

	/** The uploading user, or null if that account was removed */
	user: UserNested | null;
};

/** The uploads in a list that came from one run. */
export type UploadRunGroup = {
	/** How many uploads the list holds from the run, on this and other pages */
	fileCount: number;

	/** The run's instrument, or null when there is no run */
	instrument: InstrumentNested | null;

	/** The run, or null for uploads whose run was not detected */
	run: RunNested | null;
};

/** A page of uploads. */
export type UploadSearchResult = SearchResult & {
	/** The uploads on this page */
	items: Upload[];

	/**
	 * The runs of the uploads on this page, in order, or null unless the list is
	 * grouped by run or limited to one
	 */
	runGroups: UploadRunGroup[] | null;
};

/** The application-wide upload size ceiling, in bytes (120 GB). */
export const MAX_UPLOAD_SIZE = 120_000_000_000;

/** The default maximum upload size, in bytes (5 GB). */
export const DEFAULT_MAX_UPLOAD_SIZE = 5_000_000_000;

/**
 * The lowest upload sweep age, in days.
 *
 * The sweep measures the age from when the upload was created, not from its
 * last activity. A lower floor could delete a large upload that is still in
 * transfer on a slow connection.
 */
export const UPLOAD_SWEEP_AGE_DAYS_FLOOR = 7;

/** The highest upload sweep age, in days. */
export const UPLOAD_SWEEP_AGE_DAYS_CEILING = 365;

/** The default upload sweep age, in days. */
export const DEFAULT_UPLOAD_SWEEP_AGE_DAYS = 30;

const byteFormatter = new Intl.NumberFormat("en-US");

/** Build the message shown when a file exceeds the configured maximum. */
export function formatMaxUploadSizeMessage(maximum: number): string {
	return `File exceeds the maximum upload size of ${byteFormatter.format(maximum)} bytes.`;
}

/** Raised when a declared upload size is above the configured maximum. */
export class UploadTooLargeError extends Error {
	constructor(readonly maximum: number) {
		super(formatMaxUploadSizeMessage(maximum));
		this.name = "UploadTooLargeError";
	}
}

/** Throw UploadTooLargeError when the declared size exceeds the configured maximum. */
export function checkUploadSize(size: number, maximum: number): void {
	if (size > maximum) {
		throw new UploadTooLargeError(maximum);
	}
}

/**
 * Fields accepted when starting a direct upload.
 *
 * `size` is locked here so finalize can reject a commit that does not land
 * exactly this many bytes. It has no upper bound because the server checks it
 * against the configured maximum and answers 413.
 */
export const UploadCreateRequest = z.object({
	name: z.string().min(1).describe("The filename."),
	type: z.enum(UPLOAD_TYPES).describe("What the file contains."),
	size: z
		.number()
		.int()
		.nonnegative()
		.describe(
			"The exact file size in bytes. Must not exceed the configured maximum upload size.",
		),
});

export type UploadCreateRequest = z.infer<typeof UploadCreateRequest>;

/** The upload rule a client needs to refuse a file before transferring it. */
export type UploadPolicy = {
	maxUploadSize: number;
};
