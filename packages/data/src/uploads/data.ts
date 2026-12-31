import {
	NON_TERMINAL_JOB_STATES,
	type RunNested,
	type SortDirection,
	type Upload,
	type UploadHeader,
	type UploadRunGroup,
	type UploadSearchResult,
	type UploadSortField,
	type UploadState,
	type UploadType,
	type UserNested,
} from "@virtool/contracts";
import type { Logger } from "@virtool/logger";
import type { StorageBackend } from "@virtool/storage";
import {
	deleteKeys,
	mintRootStorageKey,
	StorageKeyNotFoundError,
} from "@virtool/storage";
import {
	and,
	asc,
	count,
	desc,
	eq,
	exists,
	gt,
	inArray,
	isNotNull,
	isNull,
	lt,
	ne,
	not,
	or,
	type SQL,
	sql,
} from "drizzle-orm";
import { uniqBy } from "es-toolkit";
import { getPageCount, getPageOffset } from "../db/pagination";
import type { Db, DbOrTx } from "../db/pg";
import { takeFirstOrThrow } from "../db/rows";
import { instruments } from "../db/schema/instruments";
import { jobs } from "../db/schema/jobs";
import { legacyReferences } from "../db/schema/references";
import { runs } from "../db/schema/runs";
import { sampleReads } from "../db/schema/samples";
import { subtractions } from "../db/schema/subtractions";
import { tasks } from "../db/schema/tasks";
import { type UploadRow, uploads as uploadsTable } from "../db/schema/uploads";
import { users as usersTable } from "../db/schema/users";
import { nowUtc, secondsAgo } from "../db/time";
import { AppError } from "../errors";
import { emit } from "../events/emit";
import {
	selectFirstSeen,
	whereInstrumentOfUpload,
	whereRunOfUpload,
} from "../runs/uploads";
import { createTask, isActive as isTaskActive } from "../tasks/data";
import { selectSetUpUsername } from "../users/username";

/** Fields needed to create an upload; `body` streams straight to storage. */
export type UploadCreateValues = {
	name: string;
	type: UploadType;
	userId: number;
	body: AsyncIterable<Uint8Array>;
	/**
	 * Aborted when the client cancels the request. A disconnect can surface as a
	 * clean end of `body` rather than an error, so this is checked after the
	 * write to keep a truncated file from being recorded as ready.
	 */
	signal?: AbortSignal;
};

/**
 * Matches upload rows that a sample claims, by a row in `sample_reads`.
 *
 * The unique constraint on `sample_reads.upload` is what stops two samples from
 * claiming one upload.
 */
function whereUploadClaimed(db: DbOrTx): SQL {
	return exists(
		db
			.select({ id: sampleReads.id })
			.from(sampleReads)
			.where(eq(sampleReads.upload, uploadsTable.id)),
	);
}

/**
 * An unfinished job is creating a live subtraction from the upload.
 *
 * This claim is not exclusive. It ends when the job does, so a file can be the
 * source of more than one subtraction and can be deleted afterwards.
 */
function selectSubtractionClaim(db: DbOrTx) {
	return db
		.select({ id: subtractions.id })
		.from(subtractions)
		.innerJoin(jobs, eq(jobs.id, subtractions.job_id))
		.where(
			and(
				eq(subtractions.upload_id, uploadsTable.id),
				eq(subtractions.deleted, false),
				inArray(jobs.state, NON_TERMINAL_JOB_STATES),
			),
		);
}

/**
 * An unfinished task is importing a reference from the upload. Like
 * {@link selectSubtractionClaim}, this claim is not exclusive.
 */
function selectReferenceClaim(db: DbOrTx) {
	return db
		.select({ id: legacyReferences.id })
		.from(legacyReferences)
		.innerJoin(tasks, eq(tasks.id, legacyReferences.task_id))
		.where(
			and(eq(legacyReferences.upload_id, uploadsTable.id), isTaskActive()),
		);
}

/** Thrown when a requested upload does not exist or is already deleted. */
export class UploadNotFoundError extends AppError {}

/**
 * Thrown when an upload is deleted while a sample, subtraction, or reference
 * claims it, or when a second sample claims it.
 */
export class UploadReservedError extends AppError {}

/**
 * Thrown when a chunked upload is finalized before its bytes reached storage.
 *
 * The client commits the block list directly to storage and then asks the
 * server to finalize; if no object is there, the commit never happened and the
 * row stays unfinished rather than being marked ready over nothing.
 */
export class UploadIncompleteError extends AppError {}

/**
 * Thrown when a finalized chunked upload's storage object is not the size the
 * client declared at init.
 *
 * The declared size is locked on the row before any bytes are staged, so a
 * client that commits an empty or partial block list finalizes an object whose
 * size differs from it and is rejected rather than recorded as ready over a
 * truncated file. The row is left unfinished; the client cancels it.
 */
export class UploadSizeMismatchError extends AppError {}

/**
 * Thrown when a resource is created from an upload that is still processing or
 * that failed to process.
 */
export class UploadNotReadyError extends AppError {
	constructor(state: "failed" | "processing") {
		super(
			state === "failed"
				? "File could not be processed."
				: "File is still being processed.",
		);
	}
}

/** The SQL condition that matches upload rows that are not deleted. */
export function whereUploadNotDeleted(): SQL {
	return isNull(uploadsTable.deletedAt);
}

/**
 * Matches uploads of `type` that are finalized and not deleted. They may still
 * be processing, so pass each state to {@link checkUploadReady}.
 */
function whereUploadFinalized(type: UploadType): SQL {
	return and(
		eq(uploadsTable.type, type),
		ne(uploadsTable.state, "uploading"),
		whereUploadNotDeleted(),
	) as SQL;
}

function checkUploadReady(state: UploadState): void {
	if (state === "failed" || state === "processing") {
		throw new UploadNotReadyError(state);
	}
}

/** Matches upload rows that are deleted. */
function whereUploadDeleted(): SQL {
	return isNotNull(uploadsTable.deletedAt);
}

/**
 * Matches upload rows that a sample, subtraction, or reference names.
 *
 * Unlike the claims, this has no condition on the state of the referrer: a
 * finished job, a soft-deleted subtraction, and an archived reference all keep
 * the row, because each one holds a foreign key to it.
 */
function whereUploadReferenced(db: DbOrTx): SQL {
	return or(
		whereUploadClaimed(db),
		exists(
			db
				.select({ id: subtractions.id })
				.from(subtractions)
				.where(eq(subtractions.upload_id, uploadsTable.id)),
		),
		exists(
			db
				.select({ id: legacyReferences.id })
				.from(legacyReferences)
				.where(eq(legacyReferences.upload_id, uploadsTable.id)),
		),
	) as SQL;
}

/** What {@link purgeDeletedUploads} removed. */
export type PurgeResult = {
	/** Objects deleted from storage. */
	objects: number;
	/** Upload rows deleted. */
	rows: number;
};

/**
 * Finish the removal of uploads that are already marked as deleted.
 *
 * Each object is deleted first, and its row's `storage_key` is then set to
 * null. A row that nothing references is then deleted. If an object deletion
 * fails, the key and the row stay, so that {@link sweepDeletedUploads} can try
 * again. Ids of rows that are not marked as deleted are ignored, so a caller
 * can pass every upload of a sample without a check of its state.
 *
 * Call this after the transaction that marks the rows commits. Nothing can add
 * a reference to a deleted upload, so the row deletion cannot race a new claim.
 */
export async function purgeDeletedUploads(
	db: DbOrTx,
	storage: StorageBackend,
	logger: Logger,
	uploadIds: number[],
): Promise<PurgeResult> {
	if (uploadIds.length === 0) {
		return { objects: 0, rows: 0 };
	}

	const withKeys = await db
		.select({ id: uploadsTable.id, storageKey: uploadsTable.storageKey })
		.from(uploadsTable)
		.where(
			and(
				inArray(uploadsTable.id, uploadIds),
				whereUploadDeleted(),
				isNotNull(uploadsTable.storageKey),
			),
		);

	const keys = withKeys
		.map(({ storageKey }) => storageKey)
		.filter((key) => key !== null);

	const failedKeys = new Set<string>();

	for (const failure of await deleteKeys(storage, keys)) {
		failedKeys.add(failure.key);
		logger.error(
			{
				uploadId: withKeys.find((row) => row.storageKey === failure.key)?.id,
				key: failure.key,
				err: failure.error,
			},
			"deleted upload cleanup failed; the sweep will retry",
		);
	}

	const deletedKeys = keys.filter((key) => !failedKeys.has(key));

	if (deletedKeys.length > 0) {
		await db
			.update(uploadsTable)
			.set({ storageKey: null })
			.where(
				and(
					inArray(uploadsTable.storageKey, deletedKeys),
					whereUploadDeleted(),
				),
			);
	}

	const rows = await db
		.delete(uploadsTable)
		.where(
			and(
				inArray(uploadsTable.id, uploadIds),
				whereUploadDeleted(),
				isNull(uploadsTable.storageKey),
				not(whereUploadReferenced(db)),
			),
		)
		.returning({ id: uploadsTable.id });

	return { objects: deletedKeys.length, rows: rows.length };
}

function toUploadHeader(row: UploadRow): UploadHeader | null {
	if (
		row.headerFlowcell === null ||
		row.headerInstrument === null ||
		row.headerLane === null ||
		row.headerRunNumber === null
	) {
		return null;
	}

	return {
		flowcell: row.headerFlowcell,
		instrument: row.headerInstrument,
		lane: row.headerLane,
		// A check constraint limits the column to these values.
		readSide: row.headerReadSide as UploadHeader["readSide"],
		runNumber: row.headerRunNumber,
	};
}

function toUpload(
	row: UploadRow,
	user: UserNested | null,
	run: RunNested | null,
): Upload {
	return {
		id: row.id,
		// Passed through, never defaulted. These columns are nullable, and an epoch
		// date substituted for a missing one renders as a real instant in 1970
		// rather than as the absence it is — `RelativeTime` renders null as nothing.
		createdAt: row.createdAt,
		error: row.error,
		header: toUploadHeader(row),
		name: row.name ?? "",
		run,
		size: row.size ?? 0,
		state: row.state,
		type: row.type ?? "",
		uploadedAt: row.uploadedAt,
		user,
	};
}

async function fetchUser(
	db: DbOrTx,
	userId: number,
): Promise<UserNested | null> {
	const [row] = await db
		.select({
			id: usersTable.id,
			username: selectSetUpUsername(usersTable.username),
			kind: usersTable.kind,
		})
		.from(usersTable)
		.where(eq(usersTable.id, userId));

	return row ?? null;
}

/** Matches uploads whose header identifies the given run. */
function whereUploadFromRun(db: DbOrTx, runId: number): SQL {
	return exists(
		db
			.select({ id: runs.id })
			.from(runs)
			.innerJoin(instruments, whereInstrumentOfUpload())
			.where(and(eq(runs.id, runId), whereRunOfUpload())),
	);
}

async function fetchRun(
	db: DbOrTx,
	uploadId: number,
): Promise<RunNested | null> {
	const [row] = await db
		.select({ id: runs.id, name: runs.name })
		.from(uploadsTable)
		.innerJoin(instruments, whereInstrumentOfUpload())
		.innerJoin(runs, whereRunOfUpload())
		.where(eq(uploadsTable.id, uploadId));

	return row ?? null;
}

async function fetchUpload(db: DbOrTx, row: UploadRow): Promise<Upload> {
	const [user, run] = await Promise.all([
		fetchUser(db, row.userId),
		fetchRun(db, row.id),
	]);

	return toUpload(row, user, run);
}

/** Which column an upload list is ordered by, and in which direction. */
export type UploadSort = {
	direction: SortDirection;
	field: UploadSortField;
};

const SORT_COLUMNS = {
	createdAt: uploadsTable.createdAt,
	name: uploadsTable.name,
	size: uploadsTable.size,
	user: selectSetUpUsername(usersTable.username),
} as const;

/**
 * The `ORDER BY` an upload list takes, defaulting to newest first.
 *
 * Every sortable column has ties — two files of the same size, two uploads made
 * in the same second — and offset pagination over a tied ordering can repeat or
 * skip rows between pages. The primary key breaks them, so the order is total.
 */
function buildOrderBy(sort: UploadSort | undefined) {
	const order = sort?.direction === "ascending" ? asc : desc;
	const column = sort ? SORT_COLUMNS[sort.field] : uploadsTable.createdAt;

	return [order(column), order(uploadsTable.id)];
}

/** Options accepted by {@link findUploads}. */
export type FindUploadsOptions = {
	/**
	 * Order by run before `sort`, in the order of the runs list, with files that
	 * have no run last. Ignored when `runId` is given.
	 */
	groupByRun?: boolean;
	page: number;
	perPage: number;

	/** Leave out uploads that are processing or failed */
	readyOnly?: boolean;

	/** Keep only uploads from this run */
	runId?: number;
	sort?: UploadSort;
	type?: UploadType;
	userId?: number;
};

/** Reduce listed uploads, in order, to one entry for each run among them. */
function toRunGroups(
	rows: {
		instrument: UploadRunGroup["instrument"];
		run: RunNested | null;
		runFileCount: number;
	}[],
): UploadRunGroup[] {
	return uniqBy(rows, ({ run }) => run?.id).map(
		({ instrument, run, runFileCount }) => ({
			fileCount: runFileCount,
			// The header can name a known instrument without identifying a run.
			instrument: run && instrument,
			run,
		}),
	);
}

export async function findUploads(
	db: DbOrTx,
	{
		groupByRun = false,
		page,
		perPage,
		readyOnly,
		runId,
		sort,
		type,
		userId,
	}: FindUploadsOptions,
): Promise<UploadSearchResult> {
	// A visible upload is finalized, not deleted, and not claimed by a sample.
	const baseFilters = [
		ne(uploadsTable.state, "uploading"),
		whereUploadNotDeleted(),
		not(whereUploadClaimed(db)),
	];

	const filters = [...baseFilters];
	if (userId !== undefined) {
		filters.push(eq(uploadsTable.userId, userId));
	}
	if (type) {
		filters.push(eq(uploadsTable.type, type));
	}
	if (readyOnly) {
		filters.push(eq(uploadsTable.state, "ready"));
	}
	if (runId !== undefined) {
		filters.push(whereUploadFromRun(db, runId));
	}

	const hasRunGroups = groupByRun || runId !== undefined;

	const listQuery = db
		.select({
			upload: uploadsTable,
			user: {
				id: usersTable.id,
				username: selectSetUpUsername(usersTable.username),
				kind: usersTable.kind,
			},
			run: { id: runs.id, name: runs.name },
			instrument: {
				id: instruments.id,
				name: instruments.name,
				serial: instruments.serial,
			},
			// Window functions run before the limit, so this counts every page.
			runFileCount: hasRunGroups
				? sql<number>`count(*) over (partition by ${runs.id})`.mapWith(Number)
				: sql<number>`0`,
		})
		.from(uploadsTable)
		.leftJoin(usersTable, eq(usersTable.id, uploadsTable.userId))
		.leftJoin(instruments, whereInstrumentOfUpload())
		.leftJoin(runs, whereRunOfUpload())
		.where(and(...filters))
		.limit(perPage)
		.offset(getPageOffset(page, perPage))
		.$dynamic();

	if (groupByRun && runId === undefined) {
		const firstSeen = selectFirstSeen(db);

		listQuery
			.leftJoin(firstSeen, eq(firstSeen.runId, runs.id))
			.orderBy(
				sql`${firstSeen.firstSeenAt} desc nulls last`,
				sql`${runs.id} desc nulls last`,
				...buildOrderBy(sort),
			);
	} else {
		listQuery.orderBy(...buildOrderBy(sort));
	}

	const [[foundRow], [totalRow], rows] = await Promise.all([
		db
			.select({ value: count() })
			.from(uploadsTable)
			.where(and(...filters)),
		db
			.select({ value: count() })
			.from(uploadsTable)
			.where(and(...baseFilters)),
		listQuery,
	]);

	const foundCount = foundRow?.value ?? 0;

	return {
		items: rows.map((row) =>
			toUpload(row.upload, row.user?.id != null ? row.user : null, row.run),
		),
		foundCount,
		totalCount: totalRow?.value ?? 0,
		page,
		pageCount: getPageCount(foundCount, perPage),
		perPage,
		runGroups: hasRunGroups ? toRunGroups(rows) : null,
	};
}

export async function createUpload(
	db: DbOrTx,
	storage: StorageBackend,
	values: UploadCreateValues,
): Promise<Upload> {
	const now = new Date();
	const nameOnDisk = `${crypto.randomUUID()}-${values.name}`;

	// Minted before the write, so the bytes land under a key the row then records
	// verbatim. `name_on_disk` no longer locates anything.
	const storageKey = mintRootStorageKey("uploads");

	const size = await storage.write(storageKey, values.body);

	// A cancelled upload can end the body stream cleanly, so the write resolves
	// with a truncated byte count instead of throwing. Bail before the insert so
	// no ready row ever points at a partial file; the written object is left to
	// the orphan sweep.
	values.signal?.throwIfAborted();

	const row = takeFirstOrThrow(
		await db
			.insert(uploadsTable)
			.values({
				createdAt: now,
				name: values.name,
				nameOnDisk,
				ready: true,
				size,
				state: "ready",
				storageKey,
				type: values.type,
				uploadedAt: now,
				userId: values.userId,
			})
			.returning(),
	);

	await emit("uploads", row.id, "create");

	return toUpload(row, await fetchUser(db, row.userId), null);
}

/** Fields needed to reserve a chunked upload before its bytes exist. */
export type PendingUploadValues = {
	name: string;
	type: UploadType;
	userId: number;
	/**
	 * The file's byte length as the client reports it at init. Recorded on the
	 * row and checked against the storage object at finalize, so the size the
	 * upload commits to cannot be moved after the bytes are staged.
	 */
	expectedSize: number;
};

/** A reserved chunked upload and the storage key its bytes belong at. */
export type PendingUpload = {
	upload: Upload;
	storageKey: string;
};

/**
 * Reserve a chunked upload, minting the storage key its bytes will land at.
 *
 * Unlike {@link createUpload}, no bytes flow through this server: the client
 * writes them straight to storage under {@link PendingUpload.storageKey} and
 * calls {@link finalizePendingUpload} afterwards. The row is `uploading`,
 * so no list shows it and no frame is emitted until it is finalized.
 *
 * The key is recorded on the row so finalize can locate the bytes and confirm
 * they arrived. The row is also what a later finalize checks ownership against,
 * which is why the reservation is persisted rather than the key just handed out.
 */
export async function createPendingUpload(
	db: DbOrTx,
	values: PendingUploadValues,
): Promise<PendingUpload> {
	const now = new Date();
	const nameOnDisk = `${crypto.randomUUID()}-${values.name}`;
	const storageKey = mintRootStorageKey("uploads");

	const row = takeFirstOrThrow(
		await db
			.insert(uploadsTable)
			.values({
				createdAt: now,
				expectedSize: values.expectedSize,
				name: values.name,
				nameOnDisk,
				ready: false,
				state: "uploading",
				storageKey,
				type: values.type,
				userId: values.userId,
			})
			.returning(),
	);

	return {
		upload: toUpload(row, await fetchUser(db, row.userId), null),
		storageKey,
	};
}

/**
 * Finalize a chunked upload once its bytes are committed to storage, and queue
 * it for processing.
 *
 * The row must belong to `userId` and still be unfinished; a mismatch reads as
 * {@link UploadNotFoundError}, so one user cannot finalize another's upload or
 * probe which ids exist. The recorded size comes from storage, never the
 * client, and a missing object means the block list was never committed —
 * {@link UploadIncompleteError} — leaving the row unfinished for a retry.
 *
 * The storage object's size must equal the size the client declared at init and
 * this row recorded; an empty or partial block list commits a smaller object
 * and is rejected with {@link UploadSizeMismatchError} rather than processed as
 * a truncated file. The row is left unfinished for the client to cancel.
 *
 * The returned upload is `processing`. It can't be used until a task makes it
 * `ready`.
 *
 * Idempotent: a row already finalized is returned unchanged, so a retried
 * finalize after a dropped response does not double-emit or queue a second task.
 */
export async function finalizePendingUpload(
	db: Db,
	storage: StorageBackend,
	uploadId: number,
	userId: number,
): Promise<Upload> {
	const row = await fetchOwnedUpload(db, uploadId, userId);

	if (row.state !== "uploading") {
		return fetchUpload(db, row);
	}

	let size: number;
	try {
		size = await storage.size(row.storageKey);
	} catch (err) {
		if (err instanceof StorageKeyNotFoundError) {
			throw new UploadIncompleteError();
		}
		throw err;
	}

	// The declared size is null only on rows that never took the chunked path,
	// which never reach finalize; when present it is the contract the committed
	// object must meet.
	if (row.expectedSize !== null && size !== row.expectedSize) {
		throw new UploadSizeMismatchError();
	}

	const finalized = await startProcessing(db, uploadId, "uploading", {
		size,
		uploadedAt: new Date(),
	});

	if (finalized === null) {
		// A cancellation, the sweep, or another finalize got there first.
		return fetchUpload(db, await fetchOwnedUpload(db, uploadId, userId));
	}

	await emit("uploads", finalized.id, "create");

	return fetchUpload(db, finalized);
}

async function fetchOwnedUpload(
	db: DbOrTx,
	uploadId: number,
	userId: number,
): Promise<UploadRow & { storageKey: string }> {
	const [row] = await db
		.select()
		.from(uploadsTable)
		.where(
			and(
				eq(uploadsTable.id, uploadId),
				eq(uploadsTable.userId, userId),
				whereUploadNotDeleted(),
			),
		);

	if (!row?.storageKey) {
		throw new UploadNotFoundError();
	}

	return { ...row, storageKey: row.storageKey };
}

/**
 * Move an upload from the state `from` to `processing`, or return `null` if it
 * has left that state.
 *
 * Also queues a `process_uploads` task. The task isn't tied to this upload: it
 * works through every upload that is processing. One is queued for each upload
 * so that the queue grows with the work, and it commits with the new state, so
 * it can't look before the upload is there to find.
 */
async function startProcessing(
	db: Db,
	uploadId: number,
	from: UploadState,
	values: Partial<Pick<UploadRow, "size" | "uploadedAt">> = {},
): Promise<UploadRow | null> {
	return db.transaction(async (tx) => {
		const [row] = await tx
			.update(uploadsTable)
			.set({ ...values, error: null, state: "processing" })
			.where(
				and(
					eq(uploadsTable.id, uploadId),
					eq(uploadsTable.state, from),
					whereUploadNotDeleted(),
				),
			)
			.returning();

		if (!row) {
			return null;
		}

		await createTask(tx, "process_uploads");

		return row;
	});
}

/**
 * Process a failed upload again. An upload in any other state is returned
 * unchanged.
 */
export async function retryUploadProcessing(
	db: Db,
	uploadId: number,
): Promise<Upload> {
	const retried = await startProcessing(db, uploadId, "failed");

	if (retried === null) {
		return getUpload(db, uploadId);
	}

	await emit("uploads", uploadId, "update");

	return fetchUpload(db, retried);
}

/** Get an upload in any state. */
export async function getUpload(db: DbOrTx, uploadId: number): Promise<Upload> {
	const [row] = await db
		.select()
		.from(uploadsTable)
		.where(and(eq(uploadsTable.id, uploadId), whereUploadNotDeleted()));

	if (!row) {
		throw new UploadNotFoundError();
	}

	return fetchUpload(db, row);
}

/** Matches uploads that are waiting for a `process_uploads` task. */
function whereUploadProcessing(): SQL {
	return and(
		eq(uploadsTable.state, "processing"),
		whereUploadNotDeleted(),
	) as SQL;
}

/**
 * Pick any upload that needs processing, or return `null` if there are none.
 *
 * Nothing claims the upload. The pick is random so that tasks running at the
 * same time rarely choose the same one, and processing one twice is harmless.
 */
export async function pickProcessingUpload(db: Db): Promise<UploadRow | null> {
	const [row] = await db
		.select()
		.from(uploadsTable)
		.where(whereUploadProcessing())
		.orderBy(sql`random()`)
		.limit(1);

	return row ?? null;
}

/**
 * Make an upload ready and record its header. Does nothing if the upload is no
 * longer processing.
 */
export async function completeUploadProcessing(
	db: Db,
	uploadId: number,
	header: UploadHeader | null,
): Promise<void> {
	await updateProcessingUpload(db, uploadId, {
		headerFlowcell: header?.flowcell ?? null,
		headerInstrument: header?.instrument ?? null,
		headerLane: header?.lane ?? null,
		headerReadSide: header?.readSide ?? null,
		headerRunNumber: header?.runNumber ?? null,
		ready: true,
		state: "ready",
	});
}

/**
 * Record why an upload could not be processed. Does nothing if the upload is no
 * longer processing.
 *
 * @param message - shown to users
 */
export async function failUploadProcessing(
	db: Db,
	uploadId: number,
	message: string,
): Promise<void> {
	await updateProcessingUpload(db, uploadId, {
		error: message,
		state: "failed",
	});
}

async function updateProcessingUpload(
	db: Db,
	uploadId: number,
	values: Partial<typeof uploadsTable.$inferInsert>,
): Promise<void> {
	const updated = await db
		.update(uploadsTable)
		.set(values)
		.where(and(eq(uploadsTable.id, uploadId), whereUploadProcessing()))
		.returning({ id: uploadsTable.id });

	if (updated.length > 0) {
		await emit("uploads", uploadId, "update");
	}
}

/**
 * Queue a `process_uploads` task if uploads need processing and no task is
 * coming for them, which happens when a task fails. Returns whether it did.
 */
export async function requeueUploadProcessing(db: Db): Promise<boolean> {
	const [[waiting], [active]] = await Promise.all([
		db
			.select({ id: uploadsTable.id })
			.from(uploadsTable)
			.where(whereUploadProcessing())
			.limit(1),
		db
			.select({ id: tasks.id })
			.from(tasks)
			.where(and(eq(tasks.type, "process_uploads"), isTaskActive()))
			.limit(1),
	]);

	if (!waiting || active) {
		return false;
	}

	await createTask(db, "process_uploads");

	return true;
}

/**
 * Cancel a chunked upload that was reserved but never finalized.
 *
 * Only the owner's own unfinished reservation is cancellable; anything else —
 * another user's row, a finalized upload, an already-deleted one — reads as
 * {@link UploadNotFoundError}. The row is marked as deleted first, and
 * {@link purgeDeletedUploads} then removes the object and the row, so a failed
 * object delete is logged rather than thrown. No frame is emitted, since an
 * unfinished upload was never in any list.
 */
export async function cancelPendingUpload(
	db: DbOrTx,
	storage: StorageBackend,
	logger: Logger,
	uploadId: number,
	userId: number,
): Promise<void> {
	const [row] = await db
		.select()
		.from(uploadsTable)
		.where(eq(uploadsTable.id, uploadId));

	if (
		!row ||
		row.deletedAt !== null ||
		row.userId !== userId ||
		row.state !== "uploading"
	) {
		throw new UploadNotFoundError();
	}

	const [cancelled] = await db
		.update(uploadsTable)
		.set({ deletedAt: new Date() })
		.where(
			and(
				eq(uploadsTable.id, uploadId),
				eq(uploadsTable.userId, userId),
				eq(uploadsTable.state, "uploading"),
				whereUploadNotDeleted(),
			),
		)
		.returning({ id: uploadsTable.id });

	if (cancelled === undefined) {
		throw new UploadNotFoundError();
	}

	await purgeDeletedUploads(db, storage, logger, [cancelled.id]);
}

/** The storage key of an upload's bytes, with the name to download them as. */
export type UploadFile = {
	key: string;
	name: string;
};

/**
 * Resolve an upload to the storage key holding its bytes and the name it was
 * uploaded under, or `null` if there is nothing to download.
 *
 * `storage_key` locates the object and `name` is what the user chose and what
 * the download is named. Both columns are nullable at the database level, so a
 * row missing either or not yet ready has no downloadable file.
 */
export async function getUploadFile(
	db: DbOrTx,
	uploadId: number,
): Promise<UploadFile | null> {
	const [row] = await db
		.select({ name: uploadsTable.name, storageKey: uploadsTable.storageKey })
		.from(uploadsTable)
		.where(
			and(
				eq(uploadsTable.id, uploadId),
				eq(uploadsTable.state, "ready"),
				whereUploadNotDeleted(),
			),
		)
		.limit(1);

	if (!row?.name || !row.storageKey) {
		return null;
	}

	return { key: row.storageKey, name: row.name };
}

/**
 * The same, resolved from `name_on_disk` rather than the row's primary key.
 *
 * `createReference` puts `name_on_disk` on an `import_reference` task's context
 * instead of the upload's id, so that string is the only handle the task has.
 * The column is unique, which makes the lookup exact.
 *
 * Nothing else should reach for this: `name_on_disk` does not locate an object
 * and is kept only because that task context is spelled in terms of it.
 */
export async function getUploadFileByNameOnDisk(
	db: DbOrTx,
	nameOnDisk: string,
): Promise<UploadFile | null> {
	const [row] = await db
		.select({ name: uploadsTable.name, storageKey: uploadsTable.storageKey })
		.from(uploadsTable)
		.where(
			and(eq(uploadsTable.nameOnDisk, nameOnDisk), whereUploadNotDeleted()),
		)
		.limit(1);

	if (!row?.name || !row.storageKey) {
		return null;
	}

	return { key: row.storageKey, name: row.name };
}

/** An upload that {@link lockUploadForUse} found usable and locked. */
export type LockedUpload = {
	id: number;
	nameOnDisk: string | null;
};

/**
 * Lock an upload as the input of a new resource, or return `null` if it is not
 * a finalized, undeleted upload of `type`. Throws {@link UploadNotReadyError} if
 * it is processing or failed.
 *
 * The lock stops {@link deleteUpload} until the caller's transaction ends.
 * Write the row that claims the upload in the same transaction. The lock is
 * shared, so more than one resource can use the upload at the same time.
 */
export async function lockUploadForUse(
	tx: DbOrTx,
	uploadId: number,
	type: UploadType,
): Promise<LockedUpload | null> {
	const [row] = await tx
		.select({
			id: uploadsTable.id,
			nameOnDisk: uploadsTable.nameOnDisk,
			state: uploadsTable.state,
		})
		.from(uploadsTable)
		.where(and(eq(uploadsTable.id, uploadId), whereUploadFinalized(type)))
		.for("share");

	if (!row) {
		return null;
	}

	checkUploadReady(row.state);

	return { id: row.id, nameOnDisk: row.nameOnDisk };
}

/**
 * Lock the given uploads so the caller can claim them for a new sample.
 *
 * Only a visible reads upload is a valid sample input, so every id must resolve
 * to a `reads` upload that is finalized and not deleted. Any other id is
 * rejected with {@link UploadNotFoundError}, exactly as a missing id is. One
 * that is processing or failed is rejected with {@link UploadNotReadyError}.
 *
 * If a sample already claims one, a {@link UploadReservedError} is thrown. This
 * check only gives the error early. The caller's `sample_reads` insert is the
 * claim, and its unique constraint on the upload is what stops a request that
 * loses a race from claiming an upload twice.
 *
 * The rows are locked until the caller's transaction ends, so
 * {@link deleteUpload} cannot run between this check and that insert. The lock
 * is exclusive and taken in id order: two callers that held a shared lock could
 * insert the same uploads in opposite orders and deadlock.
 */
export async function lockUnclaimedUploads(
	db: DbOrTx,
	uploadIds: number[],
): Promise<void> {
	const ids = [...new Set(uploadIds)];

	if (ids.length === 0) {
		return;
	}

	const existing = await db
		.select({
			id: uploadsTable.id,
			claimed: whereUploadClaimed(db),
			state: uploadsTable.state,
		})
		.from(uploadsTable)
		.where(and(inArray(uploadsTable.id, ids), whereUploadFinalized("reads")))
		.orderBy(asc(uploadsTable.id))
		.for("no key update");

	if (existing.length !== ids.length) {
		throw new UploadNotFoundError();
	}

	for (const { state } of existing) {
		checkUploadReady(state);
	}

	if (existing.some((row) => row.claimed)) {
		throw new UploadReservedError();
	}
}

/**
 * Delete an upload: its object, then its row if nothing references it.
 *
 * A row that a subtraction or a reference still names stays, marked as deleted
 * and with no `storage_key`.
 *
 * Throws {@link UploadReservedError} while a sample, an unfinished subtraction
 * job, or an unfinished reference import claims the upload.
 */
export async function deleteUpload(
	db: Db,
	storage: StorageBackend,
	logger: Logger,
	uploadId: number,
): Promise<void> {
	await db.transaction(async (tx) => {
		const [locked] = await tx
			.select({ id: uploadsTable.id })
			.from(uploadsTable)
			.where(and(eq(uploadsTable.id, uploadId), whereUploadNotDeleted()))
			.for("no key update");

		if (!locked) {
			throw new UploadNotFoundError();
		}

		/* Keep this apart from the locking select. A statement that waits for a
		   lock still reads other tables as they were before the wait, so it would
		   miss a claim committed by the transaction it waited for. */
		const [claimed] = await tx
			.select({ id: uploadsTable.id })
			.from(uploadsTable)
			.where(
				and(
					eq(uploadsTable.id, uploadId),
					or(
						whereUploadClaimed(tx),
						exists(selectSubtractionClaim(tx)),
						exists(selectReferenceClaim(tx)),
					),
				),
			);

		if (claimed) {
			throw new UploadReservedError();
		}

		await tx
			.update(uploadsTable)
			.set({ deletedAt: new Date() })
			.where(eq(uploadsTable.id, uploadId));
	});

	await purgeDeletedUploads(db, storage, logger, [uploadId]);

	await emit("uploads", uploadId, "delete");
}

/** What {@link reapStaleUploads} selected and what it removed. */
export type ReapResult = {
	/** Rows the predicate selected. */
	found: number;
	/** Rows this run marked as deleted. */
	deleted: number;
};

/**
 * Matches unfinished uploads that {@link reapStaleUploads} deletes: not
 * deleted, created more than `olderThanSeconds` ago, and named by nothing.
 *
 * The result is NULL, not false, for a row with a NULL `created_at`.
 */
export function whereUploadStale(db: DbOrTx, olderThanSeconds: number): SQL {
	/* The cutoff is Postgres's clock, not a bound `Date`, so the sweep selects
	   against the same instant it stamps `deleted_at` with.

	   `lockUnclaimedUploads` never accepts an unfinished upload, but the
	   reference check stays: `state` is not enforced against the referring rows
	   in the database. */
	return and(
		eq(uploadsTable.state, "uploading"),
		whereUploadNotDeleted(),
		lt(uploadsTable.createdAt, secondsAgo(olderThanSeconds)),
		not(whereUploadReferenced(db)),
	) as SQL;
}

/**
 * Delete unfinished (`uploading`) chunked uploads whose client never
 * committed its block list or never called finalize.
 *
 * Each row is marked as deleted, and {@link purgeDeletedUploads} then removes
 * its object and the row. It emits no frame, where `deleteUpload` does: no
 * list shows an unfinished upload.
 *
 * The caller must pass a cutoff far longer than any real upload takes, so that
 * an in-flight one is never swept. Azure expires uncommitted blocks on its own
 * after a week; this clears the row and any object a stalled commit did land.
 */
export async function reapStaleUploads(
	db: Db,
	storage: StorageBackend,
	logger: Logger,
	olderThanSeconds: number,
	signal?: AbortSignal,
): Promise<ReapResult> {
	const candidates = await db
		.select({ id: uploadsTable.id })
		.from(uploadsTable)
		.where(whereUploadStale(db, olderThanSeconds))
		.orderBy(asc(uploadsTable.id));

	let deleted = 0;

	for (const candidate of candidates) {
		signal?.throwIfAborted();

		// The guard makes a second run a no-op against a row that another writer
		// deleted or finalized since the select.
		const [reaped] = await db
			.update(uploadsTable)
			.set({ deletedAt: nowUtc() })
			.where(
				and(
					eq(uploadsTable.id, candidate.id),
					eq(uploadsTable.state, "uploading"),
					whereUploadNotDeleted(),
				),
			)
			.returning({ id: uploadsTable.id });

		if (reaped === undefined) {
			continue;
		}

		deleted += 1;

		await purgeDeletedUploads(db, storage, logger, [reaped.id]);
	}

	return { found: candidates.length, deleted };
}

/**
 * Matches deleted uploads that {@link sweepDeletedUploads} has work for: the
 * object deletion is not confirmed, or nothing references the row.
 */
export function whereUploadSweepable(db: DbOrTx): SQL {
	return and(
		whereUploadDeleted(),
		or(isNotNull(uploadsTable.storageKey), not(whereUploadReferenced(db))),
	) as SQL;
}

/**
 * How many objects and rows a complete {@link sweepDeletedUploads} run would
 * delete if no object deletion failed.
 */
export async function getDeletedUploadSweepReport(
	db: DbOrTx,
): Promise<PurgeResult> {
	const [[objects], [rows]] = await Promise.all([
		db
			.select({ value: count() })
			.from(uploadsTable)
			.where(and(whereUploadDeleted(), isNotNull(uploadsTable.storageKey))),
		db
			.select({ value: count() })
			.from(uploadsTable)
			.where(and(whereUploadDeleted(), not(whereUploadReferenced(db)))),
	]);

	return { objects: objects?.value ?? 0, rows: rows?.value ?? 0 };
}

const SWEEP_BATCH_SIZE = 100;

/**
 * Finish the removal of every deleted upload, with
 * {@link purgeDeletedUploads}, in batches.
 *
 * This retries object deletions that failed, and deletes rows that lost their
 * last reference without a purge. Each batch commits on its own, and a finished
 * row no longer matches, so an interrupted run loses no work and the next run
 * continues. A row whose object deletion fails again stays for the next run;
 * the id cursor keeps this run from selecting it a second time.
 */
export async function sweepDeletedUploads(
	db: Db,
	storage: StorageBackend,
	logger: Logger,
	onProgress?: (percent: number) => Promise<void>,
	signal?: AbortSignal,
): Promise<PurgeResult> {
	const [total] = await db
		.select({ value: count() })
		.from(uploadsTable)
		.where(whereUploadSweepable(db));

	const found = total?.value ?? 0;
	const result: PurgeResult = { objects: 0, rows: 0 };

	let cursor = 0;
	let processed = 0;

	while (true) {
		signal?.throwIfAborted();

		const batch = await db
			.select({ id: uploadsTable.id })
			.from(uploadsTable)
			.where(and(gt(uploadsTable.id, cursor), whereUploadSweepable(db)))
			.orderBy(asc(uploadsTable.id))
			.limit(SWEEP_BATCH_SIZE);

		const last = batch.at(-1);

		if (last === undefined) {
			return result;
		}

		const purged = await purgeDeletedUploads(
			db,
			storage,
			logger,
			batch.map(({ id }) => id),
		);

		result.objects += purged.objects;
		result.rows += purged.rows;
		cursor = last.id;
		processed += batch.length;

		// Rows deleted elsewhere since the count can put `processed` past `found`.
		await onProgress?.(Math.min(100, (processed / Math.max(found, 1)) * 100));
	}
}
