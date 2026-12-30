import {
	type IlluminaHeader,
	inferInstrumentModel,
} from "@virtool/bio/illumina";
import { z } from "zod";
import {
	type BatchArgs,
	type BatchResult,
	type DataMigrationArgs,
	defineBackfill,
} from "../define";
import { readStoredHeader } from "./run-info-header";

type Transaction = Parameters<
	Parameters<DataMigrationArgs["client"]["begin"]>[1]
>[0];

/** The last row finished in the table being worked through. */
const Cursor = z.object({
	table: z.enum(["uploads", "samples"]),
	id: z.number().int(),
});

type Cursor = z.infer<typeof Cursor>;

type RunIdentity = Pick<
	IlluminaHeader,
	"flowcell" | "instrument" | "runNumber"
>;

type UploadToRead = { id: number; storageKey: string; userId: number };

type SampleRead = {
	flowcell: string | null;
	instrument: string | null;
	runNumber: number | null;
	sampleId: number;
	storageKey: string | null;
	uploadId: number | null;
	userId: number;
};

function readHeader(
	{ logger, signal, storage }: DataMigrationArgs,
	key: string,
): Promise<IlluminaHeader | null> {
	return readStoredHeader(storage, key, logger, signal);
}

/** Return the run with this identity, creating it and its instrument if new. */
async function upsertRun(
	sql: Transaction,
	{ flowcell, instrument, runNumber }: RunIdentity,
	userId: number,
): Promise<number> {
	await sql`
		INSERT INTO public.instruments (created_at, model, name, serial)
		VALUES (
			now() AT TIME ZONE 'utc',
			${inferInstrumentModel(instrument)},
			${instrument},
			${instrument}
		)
		ON CONFLICT (serial) DO NOTHING
	`;
	await sql`
		INSERT INTO public.runs (
			auto_create, created_at, flowcell, instrument_id, library_type, name,
			origin, run_number, updated_at, user_id
		)
		SELECT
			false, now() AT TIME ZONE 'utc', ${flowcell}, id, 'normal',
			${`${instrument}_${runNumber}_${flowcell}`},
			'detected', ${runNumber}, now() AT TIME ZONE 'utc', ${userId}
		FROM public.instruments
		WHERE serial = ${instrument}
		ON CONFLICT (instrument_id, run_number, flowcell) DO NOTHING
	`;

	const [run] = await sql<{ id: number }[]>`
		SELECT r.id
		FROM public.runs AS r
		JOIN public.instruments AS i ON i.id = r.instrument_id
		WHERE i.serial = ${instrument}
		  AND r.run_number = ${runNumber}
		  AND r.flowcell = ${flowcell}
	`;

	if (!run) {
		throw new Error("run not found after it was created");
	}

	return run.id;
}

async function recordUploadHeader(
	sql: Transaction,
	uploadId: number,
	header: IlluminaHeader,
): Promise<void> {
	await sql`
		UPDATE public.uploads
		SET
			header_flowcell = ${header.flowcell},
			header_instrument = ${header.instrument},
			header_lane = ${header.lane},
			header_read_side = ${header.readSide},
			header_run_number = ${header.runNumber}
		WHERE id = ${uploadId} AND header_instrument IS NULL
	`;
}

/** Record the headers of uploads whose own files still exist. */
async function runUploadBatch(
	args: BatchArgs<Cursor>,
): Promise<BatchResult<Cursor>> {
	const { batchSize, client, cursor } = args;

	const uploads = await client<UploadToRead[]>`
		SELECT id, storage_key AS "storageKey", user_id AS "userId"
		FROM public.uploads
		WHERE id > ${cursor.id}
		  AND type = 'reads'
		  AND state = 'ready'
		  AND deleted_at IS NULL
		  AND storage_key IS NOT NULL
		  AND header_instrument IS NULL
		ORDER BY id
		LIMIT ${batchSize}
	`;

	const last = uploads.at(-1);

	if (!last) {
		return { cursor: { table: "samples", id: 0 }, processed: 0 };
	}

	const headers = await Promise.all(
		uploads.map((upload) => readHeader(args, upload.storageKey)),
	);

	await client.begin(async (sql) => {
		for (const [index, upload] of uploads.entries()) {
			const header = headers[index];

			if (header) {
				await upsertRun(sql, header, upload.userId);
				await recordUploadHeader(sql, upload.id, header);
			}
		}
	});

	return {
		cursor: { table: "uploads", id: last.id },
		processed: uploads.length,
	};
}

/** A sample's read, the identity of its run, and its header if it was read. */
type IdentifiedRead = {
	header: IlluminaHeader | null;
	identity: RunIdentity | null;
	read: SampleRead;
};

/** Use the identity on the read's upload, or else read the sample's own file. */
async function identifyRead(
	args: DataMigrationArgs,
	read: SampleRead,
): Promise<IdentifiedRead> {
	const { flowcell, instrument, runNumber, storageKey } = read;

	if (flowcell !== null && instrument !== null && runNumber !== null) {
		return {
			header: null,
			identity: { flowcell, instrument, runNumber },
			read,
		};
	}

	const header =
		storageKey === null ? null : await readHeader(args, storageKey);

	return { header, identity: header, read };
}

/** The run identity that every read has, or `null` if one differs or has none. */
function getSharedIdentity(reads: IdentifiedRead[]): RunIdentity | null {
	const first = reads[0]?.identity ?? null;

	return first !== null &&
		reads.every(
			({ identity }) =>
				identity?.flowcell === first.flowcell &&
				identity.instrument === first.instrument &&
				identity.runNumber === first.runNumber,
		)
		? first
		: null;
}

/** Set the run of samples that have none. */
async function runSampleBatch(
	args: BatchArgs<Cursor>,
): Promise<BatchResult<Cursor> | null> {
	const { batchSize, client, cursor } = args;

	const samples = await client<{ id: number }[]>`
		SELECT id::float8 AS id
		FROM public.legacy_samples
		WHERE id > ${cursor.id} AND run_id IS NULL
		ORDER BY id
		LIMIT ${batchSize}
	`;

	const last = samples.at(-1);

	if (!last) {
		return null;
	}

	const reads = await client<SampleRead[]>`
		SELECT
			s.id::float8 AS "sampleId",
			sr.storage_key AS "storageKey",
			u.id AS "uploadId",
			u.header_flowcell AS flowcell,
			u.header_instrument AS instrument,
			u.header_run_number AS "runNumber",
			COALESCE(u.user_id, s.user_id) AS "userId"
		FROM public.legacy_samples AS s
		JOIN public.sample_reads AS sr ON sr.sample_id = s.id
		LEFT JOIN public.uploads AS u ON u.id = sr.upload
		WHERE s.id > ${cursor.id} AND s.id <= ${last.id} AND s.run_id IS NULL
		ORDER BY s.id, sr.name
	`;

	const identified = await Promise.all(
		reads.map((read) => identifyRead(args, read)),
	);

	await client.begin(async (sql) => {
		for (const { header, read } of identified) {
			if (header) {
				await upsertRun(sql, header, read.userId);

				if (read.uploadId !== null) {
					await recordUploadHeader(sql, read.uploadId, header);
				}
			}
		}

		for (const { id } of samples) {
			const own = identified.filter(({ read }) => read.sampleId === id);
			const identity = getSharedIdentity(own);
			const userId = own[0]?.read.userId;

			if (identity && userId !== undefined) {
				const runId = await upsertRun(sql, identity, userId);

				await sql`
					UPDATE public.legacy_samples
					SET run_id = ${runId}
					WHERE id = ${id} AND run_id IS NULL
				`;
			}
		}
	});

	return {
		cursor: { table: "samples", id: last.id },
		processed: samples.length,
	};
}

/**
 * Detect the runs of reads that were uploaded before detection existed.
 *
 * Uploads go first, so that an unfinished sample, which has no file of its own,
 * can take its run from them. A finished sample's uploads have no files left,
 * and its own file has the same headers.
 */
export const runInfo = defineBackfill<Cursor>({
	key: "run_info",
	version: 1,
	migrationTag: "0071_backfill_run_info",
	kind: "backfill",
	description: "detect the runs of existing reads uploads and samples",
	batchSize: 20,
	cursor: Cursor,
	initialCursor: { table: "uploads", id: 0 },
	async runBatch(args) {
		return args.cursor.table === "uploads"
			? runUploadBatch(args)
			: runSampleBatch(args);
	},
});
