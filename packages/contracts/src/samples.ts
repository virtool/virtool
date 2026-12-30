import { z } from "zod";
import type { GroupMinimal } from "./groups";
import type { JobNested } from "./jobs";
import type { LabelNested } from "./labels";
import type { RunNested } from "./runs";
import { type SearchResult, SORT_DIRECTIONS } from "./search";
import type { SubtractionNested } from "./subtractions";
import type { UserNested } from "./users";
import {
	calendarDateSchema,
	pageSchema,
	perPageSchema,
	rowIdSchema,
	searchTermSchema,
} from "./validation";

/**
 * The library preparation used to create a sample.
 *
 * A schema rather than a plain union because the jobs API serves it to a
 * workflow, whose client parses the response — and every workflow branches on
 * it to decide whether it is running paired or amplicon logic.
 */
export const LibraryType = z.enum(["amplicon", "srna", "other", "normal"]);

export type LibraryType = z.infer<typeof LibraryType>;

/** The state of a single workflow for a sample. */
export type WorkflowState = "complete" | "pending" | "none" | "incompatible";

/** The state of each workflow tracked for a sample. */
export type SampleWorkflows = {
	/** The state of the Nuvs workflow */
	nuvs: WorkflowState;

	/** The state of the Pathoscope workflow */
	pathoscope: WorkflowState;
};

/**
 * The creation job embedded in a sample. A job nested in a sample is always the
 * `create_sample` job that built it.
 */
export type SampleJobNested = JobNested & { workflow: "create_sample" };

/** An input upload embedded in a sample reads file. */
export type SampleReadUpload = {
	id: number;
	name: string;
	size: number | null;
	uploadedAt: Date | null;
	user: UserNested | null;
};

/** A reads file that makes up a sample. */
export type Read = {
	downloadUrl: string;
	id: number;
	name: string;
	nameOnDisk: string;
	sample: number;
	size: number;

	/**
	 * The object's complete key in storage, as recorded when it was written, or
	 * null for a file that predates keys being recorded.
	 *
	 * Nothing composes this from the row's identity: a migrated file keeps
	 * whatever prefix its object was written under, so no pattern reconstructs
	 * one. A workflow reads the bytes itself and has no other way to locate them.
	 */
	storageKey: string | null;

	upload?: SampleReadUpload | null;

	/** When the file was uploaded, or null for a row that predates the column. */
	uploadedAt: Date | null;
};

/**
 * The FastQC quality charts associated with a sample.
 *
 * A schema rather than a plain type because the jobs API validates an
 * incoming quality blob at sample finalize; `@virtool/bio`'s FastQC parser is
 * what produces it.
 */
export const Quality = z.object({
	/** Data for the per-base quality chart */
	bases: z.array(z.array(z.number())),

	/** Data for the composition chart */
	composition: z.array(z.array(z.number())),

	/** The read count of the sample */
	count: z.number().int().nonnegative(),

	/** The quality-score encoding */
	encoding: z.string(),

	/** The GC content of the sample as a percentage */
	gc: z.number(),

	/** The read-length range */
	length: z.array(z.number()),

	/** Data for the sequences chart */
	sequences: z.array(z.number()),
});

export type Quality = z.infer<typeof Quality>;

/** A sample reduced to the fields shown in resource listings. */
export type SampleMinimal = {
	createdAt: Date;
	host: string;
	id: number;
	isolate: string;
	job?: SampleJobNested;
	labels: LabelNested[];
	libraryType: LibraryType;
	name: string;
	notes: string;
	nuvs: boolean | string;
	pathoscope: boolean | string;
	ready: boolean;
	user: UserNested;
	workflows: SampleWorkflows;
};

/** A complete sample, as returned by the detail endpoint. */
export type Sample = SampleMinimal & {
	allRead: boolean;
	allWrite: boolean;
	format: string;
	group: GroupMinimal | null;
	groupRead: boolean;
	groupWrite: boolean;
	hold: boolean;
	isLegacy: boolean;
	locale: string;
	paired: boolean;
	quality: Quality | null;
	reads: Read[];

	/** The sequencing run the reads came from */
	run: RunNested | null;
	subtractions: SubtractionNested[];
};

/** The columns a sample list can be sorted by. */
export const SAMPLE_SORT_FIELDS = ["createdAt", "name", "user"] as const;

/** A column a sample list can be sorted by. */
export type SampleSortField = (typeof SAMPLE_SORT_FIELDS)[number];

/** A page of samples with pagination metadata. */
export type SampleSearchResult = SearchResult & {
	items: SampleMinimal[];
};

/** The filters, order, and page accepted when searching samples. */
export const SampleSearchRequest = z.object({
	term: searchTermSchema.describe(
		"Finds samples whose name contains this text. Ignores case.",
	),
	labels: z
		.array(rowIdSchema)
		.max(100)
		.default([])
		.describe("A label ID. Finds samples with at least one of the labels."),
	users: z
		.array(rowIdSchema)
		.max(100)
		.default([])
		.describe("A user ID. Finds samples that belong to one of the users."),
	groups: z
		.array(rowIdSchema)
		.max(100)
		.default([])
		.describe("A group ID. Finds samples that belong to one of the groups."),
	workflows: z
		.array(z.string().max(100))
		.max(100)
		.default([])
		.describe("A workflow and its state, such as `nuvs:ready`."),
	createdAfter: calendarDateSchema
		.optional()
		.describe("The first day to include, as `YYYY-MM-DD` in UTC."),
	createdBefore: calendarDateSchema
		.optional()
		.describe("The last day to include, as `YYYY-MM-DD` in UTC."),
	// No default: the server falls back to the creation date, so a shareable
	// `direction` URL still orders the implicit column it marks.
	sort: z
		.enum(SAMPLE_SORT_FIELDS)
		.optional()
		.describe(
			"The field that sets the order. Without this parameter, the server uses `createdAt`.",
		),
	direction: z
		.enum(SORT_DIRECTIONS)
		.default("descending")
		.describe("The direction of the order."),
	page: pageSchema.describe("The page number."),
	perPage: perPageSchema.describe("The number of samples on each page."),
});

export type SampleSearchRequest = z.infer<typeof SampleSearchRequest>;

/** The rights fields that can be changed on a sample. */
export type SampleRightsUpdate = {
	allRead?: boolean;
	allWrite?: boolean;
	group?: number | string | null;
	groupRead?: boolean;
	groupWrite?: boolean;
};

/**
 * Fields accepted when creating a sample. A name is required; the rest default
 * to empty. `group` is a group id, a legacy string, or null (`""` and `"none"`
 * mean "no group"); `files` is one or two reads uploads.
 */
export const SampleCreateRequest = z.object({
	name: z
		.string()
		.trim()
		.min(1)
		.describe("The name of the sample. Must be unique."),
	host: z.string().trim().default("").describe("The host of the sample."),
	isolate: z
		.string()
		.trim()
		.default("")
		.describe("The isolate that the sample comes from."),
	locale: z
		.string()
		.trim()
		.default("")
		.describe("The place where the sample was collected."),
	notes: z.string().default("").describe("Notes about the sample."),
	libraryType: z
		.enum(["amplicon", "srna", "other", "normal"])
		.default("normal")
		.describe("The type of the sequencing library."),
	group: z.union([z.number().int(), z.string(), z.null()]).default(null).meta({
		description:
			"The ID of the group that owns the sample. Required when the instance requires a sample group.",
		documentedType: "integer or null",
	}),
	subtractions: z
		.array(rowIdSchema)
		.default([])
		.describe("Default subtraction IDs."),
	labels: z.array(rowIdSchema).default([]).describe("Label IDs."),
	files: z
		.array(rowIdSchema)
		.min(1)
		.max(2)
		.describe("One upload ID for unpaired reads, or two for paired reads."),
});

export type SampleCreateRequest = z.infer<typeof SampleCreateRequest>;

/** Fields accepted when updating a sample. Only those present are changed. */
export const SampleUpdateRequest = z.object({
	name: z.string().trim().min(1).optional(),
	host: z.string().trim().optional(),
	isolate: z.string().trim().optional(),
	locale: z.string().trim().optional(),
	notes: z.string().trim().optional(),
	labels: z.array(rowIdSchema).optional(),
	subtractions: z.array(rowIdSchema).optional(),
});

export type SampleUpdateRequest = z.infer<typeof SampleUpdateRequest>;

/**
 * Derive a user-friendly filename for a sample's read file from the sample
 * name and the stored read name
 * (e.g. "Sample 1" and "reads_2.fq.gz" -> "Sample_1_2.fq.gz").
 */
export function getReadDownloadName(
	sampleName: string,
	readName: string,
): string {
	const side = readName.match(/reads_(\d+)/)?.[1] ?? "1";
	return `${sampleName.replace(/[/\\:*?"<>|\s]/g, "_")}_${Number(side)}.fq.gz`;
}
