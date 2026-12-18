/**
 * Building a create_sample run's context.
 *
 * One metadata read and one download per upload, all before step 1. An upload
 * whose object is missing therefore fails the run before the first subprocess
 * is spawned, rather than at whichever step first touches the file.
 *
 * Every value below survives a JSON round trip. `createWorkflowContext` asserts
 * that on every run, so nothing here may be a handle, a closure, or a class
 * instance.
 */

import { isBzip2, isGzipped } from "@virtool/archive/compression";
import type { WorkflowSampleUpload } from "@virtool/contracts";
import { WorkflowSample } from "@virtool/contracts";
import {
	type BuildContextInput,
	downloadToPath,
	readIdArg,
} from "@virtool/workflow";
import { type CreateSamplePaths, workPaths } from "./paths";

/** The compression of an upload, as read from its first bytes. */
export type UploadFormat = "bzip2" | "gzip" | "plain";

/** The eagerly resolved data half of a create_sample run's context. */
export type CreateSampleData = {
	/** The sample this run finalizes */
	sampleId: number;

	/** The sample's name, for logging */
	sampleName: string;

	/**
	 * The recorded key each upload was read from, in the order the sample names
	 * them — the order that decides which becomes `reads_1.fq.gz`.
	 */
	uploadStorageKeys: string[];

	/**
	 * How each upload is actually compressed, positionally.
	 *
	 * The name never says: a user may upload `reads.fastq.gz` that is plain
	 * text, or `reads.fastq` that is not. `normalize_reads` branches on this to
	 * decide whether a read is renamed, compressed, or converted.
	 */
	uploadFormats: UploadFormat[];

	paths: CreateSamplePaths;
};

export async function buildCreateSampleContext({
	client,
	job,
	logger,
	storage,
	workPath,
}: BuildContextInput): Promise<CreateSampleData> {
	const sampleId = readIdArg(job.args, "sample_id");

	const sample = await client.request({
		method: "GET",
		path: `/samples/${sampleId}`,
		schema: WorkflowSample,
	});

	const uploads = resolveUploads(sample);
	const paths = workPaths(
		workPath,
		uploads.map((upload) => upload.name),
	);

	logger.info(
		{ sampleId, sampleName: sample.name, uploads: uploads.length },
		"resolved sample metadata",
	);

	// Concurrent because the two are independent objects and a paired sample's
	// reads are the largest thing this pod moves — several gigabytes each, and
	// nothing downstream can start until both have landed.
	//
	// Iterating the paths rather than the uploads keeps the pairing on one
	// index: `workPaths` was handed these names in this order.
	await Promise.all(
		paths.reads.map((read, index) => {
			const upload = uploads[index];

			if (upload === undefined) {
				throw new Error(`No upload for read ${index + 1}`);
			}

			return downloadToPath(storage, upload.storageKey, read.upload);
		}),
	);

	const uploadFormats = await Promise.all(
		paths.reads.map((read) => getUploadFormat(read.upload)),
	);

	logger.info({ formats: uploadFormats }, "downloaded uploads");

	return {
		sampleId,
		sampleName: sample.name,
		uploadStorageKeys: uploads.map((upload) => upload.storageKey),
		uploadFormats,
		paths,
	};
}

async function getUploadFormat(path: string): Promise<UploadFormat> {
	if (await isGzipped(path)) {
		return "gzip";
	}

	return (await isBzip2(path)) ? "bzip2" : "plain";
}

/** An upload with the two nullable fields this workflow cannot do without. */
type ResolvedUpload = { name: string; storageKey: string };

/**
 * Locate the uploads holding the raw reads.
 *
 * A sample this workflow is running has only pending reads, which have no file
 * until finalize, so the uploads are the only files it has, and a run that
 * cannot reach them has nothing to do. Both the name and the key are nullable
 * wherever their columns are, and there is no fallback that finds the object:
 * nothing composes a key from row identity on either side.
 *
 * **Neither `sample.paired` nor `sample.reads` decides the count.** `getSample`
 * derives `paired` from the completed reads, and there are none until finalize,
 * so a running job is always served `paired: false`. The uploads are the only
 * statement of how many files there are.
 */
function resolveUploads(sample: WorkflowSample): ResolvedUpload[] {
	const { uploads } = sample;

	if (uploads.length !== 1 && uploads.length !== 2) {
		throw new Error(
			`Sample ${sample.id} names ${uploads.length} uploads; expected one or two`,
		);
	}

	const resolved = uploads.map((upload) => resolveUpload(sample.id, upload));

	// Two uploads may legitimately be distinct rows carrying the same filename,
	// and both would download onto one path — leaving the sample finalized with
	// one read stored twice and nothing to say so.
	if (new Set(resolved.map((upload) => upload.name)).size !== resolved.length) {
		throw new Error(
			`Sample ${sample.id} names two uploads with the same filename`,
		);
	}

	return resolved;
}

/**
 * A path segment that is a plain filename.
 *
 * `uploads.name` is whatever the user called the file, and it is joined onto
 * the work path to decide where the bytes land. A name carrying a separator or
 * a `..` segment would write outside `uploads/` — and the rename that
 * `normalize_reads` makes only holds within one directory.
 */
const PLAIN_FILENAME = /^[^/\\]+$/;

function resolveUpload(
	sampleId: number,
	upload: WorkflowSampleUpload,
): ResolvedUpload {
	if (!upload.name) {
		throw new Error(`Sample ${sampleId} upload ${upload.id} records no name`);
	}

	if (
		!PLAIN_FILENAME.test(upload.name) ||
		upload.name === "." ||
		upload.name === ".."
	) {
		throw new Error(
			`Sample ${sampleId} upload ${upload.id} has a name that is not a plain filename: ${JSON.stringify(upload.name)}`,
		);
	}

	if (!upload.storageKey) {
		throw new Error(
			`Sample ${sampleId} upload ${upload.id} records no storage key`,
		);
	}

	return { name: upload.name, storageKey: upload.storageKey };
}
