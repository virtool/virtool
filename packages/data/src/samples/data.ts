import type {
	GroupMinimal,
	LabelNested,
	LibraryType,
	Quality,
	Read,
	Sample,
	SampleCreateRequest,
	SampleJobNested,
	SampleMinimal,
	SampleRightsUpdate,
	SampleSearchResult,
	SampleSortField,
	SampleUpdateRequest,
	SampleWorkflows,
	SortDirection,
	SubtractionNested,
	UserNested,
	WorkflowState,
} from "@virtool/contracts";
import { AnalysisWorkflow, getReadDownloadName } from "@virtool/contracts";
import type { Logger } from "@virtool/logger";
import { deleteKeys, type StorageBackend } from "@virtool/storage";
import {
	and,
	asc,
	count,
	desc,
	eq,
	exists,
	gte,
	ilike,
	inArray,
	lt,
	not,
	or,
	type SQL,
	sql,
} from "drizzle-orm";
import { isUniqueViolation } from "../db/errors";
import { getPageCount, getPageOffset } from "../db/pagination";
import type { Db, DbOrTx } from "../db/pg";
import { takeFirstOrThrow } from "../db/rows";
import { analyses, analysisFiles } from "../db/schema/analyses";
import { groups, userGroups } from "../db/schema/groups";
import { instruments } from "../db/schema/instruments";
import { labels } from "../db/schema/labels";
import { runs } from "../db/schema/runs";
import {
	type LegacySampleRow,
	legacySampleLabels,
	legacySampleSubtractions,
	legacySamples,
	sampleReads,
} from "../db/schema/samples";
import { subtractions } from "../db/schema/subtractions";
import { uploads } from "../db/schema/uploads";
import { users } from "../db/schema/users";
import { sampleViews } from "../db/schema/views";
import { toSearchPattern } from "../db/search";
import { AppError } from "../errors";
import { emit } from "../events/emit";
import { groupMinimalColumns } from "../groups/data";
import { canCreateFromInstrument } from "../instruments/data";
import { createJob, getJobs } from "../jobs/data";
import { whereInstrumentOfUpload, whereRunOfUpload } from "../runs/uploads";
import { getSettings } from "../settings/data";
import {
	lockUnclaimedUploads,
	purgeDeletedUploads,
	UploadReservedError,
	whereUploadNotDeleted,
} from "../uploads/data";
import { selectSetUpUsername } from "../users/username";

/** A read or write right on a sample. */
export type SampleRight = "read" | "write";

/** The caller resolved to the identity used for per-sample authorization. */
export type SampleActor = {
	userId: number;
	groupIds: number[];
	isAdmin: boolean;
};

/** Which column a sample list is ordered by, and in which direction. */
export type SampleSort = {
	direction: SortDirection;
	field: SampleSortField;
};

/** Filters and pagination accepted by {@link findSamples}. */
export type FindSamplesOptions = {
	page: number;
	perPage: number;
	term: string;
	labels: number[];
	users: number[];
	workflows: string[];
	groups: number[];

	/** The run a sample must belong to */
	runId?: number;

	/** The column and direction to order by, or undefined for newest first. */
	sort?: SampleSort;

	/**
	 * The inclusive instant a sample must have been created at or after. The
	 * bound is half-open with {@link FindSamplesOptions.createdBefore} so that
	 * adjacent ranges neither overlap nor leave a gap.
	 */
	createdAfter: Date | null;

	/** The exclusive instant a sample must have been created before. */
	createdBefore: Date | null;
};

/**
 * The fields a sample is created from, plus the creating user. The handler
 * coerces the request's `group` (id, legacy string, or null) to an id or null
 * before it reaches here.
 */
export type CreateSampleValues = Omit<SampleCreateRequest, "group"> & {
	group: number | null;

	/**
	 * Defaults to the run detected from the uploads. An explicit null leaves the
	 * sample without a run.
	 */
	runId?: number | null;
	userId: number;
};

/** The fields that can be changed when updating a sample. */
export type UpdateSampleValues = SampleUpdateRequest;

/** A reads file a create_sample job wrote, as {@link finalizeSample} records it. */
export type SampleReadValues = {
	/** `reads_1.fq.gz` or `reads_2.fq.gz`; the caller has already checked it. */
	name: string;

	/** The byte count the caller read back from storage, never a declared one. */
	size: number;

	/** The complete key the workflow wrote to, recorded verbatim. */
	storageKey: string;
};

/** Fields a create_sample job supplies when it finishes. */
export type FinalizeSampleValues = {
	quality: Quality;
	files: SampleReadValues[];
};

/**
 * One of the uploads a sample was created from, as {@link getSampleUploads}
 * resolves it.
 *
 * Every field but the id mirrors a nullable column. A null `storageKey` means
 * the upload has no object.
 */
export type SampleUploadFile = {
	id: number;
	name: string | null;
	size: number | null;
	storageKey: string | null;
};

/** Thrown when a requested sample does not exist. */
export class SampleNotFoundError extends AppError {}

/** Thrown when a sample has already been finalized. */
export class SampleAlreadyFinalizedError extends AppError {}

/** Thrown when a job tries to finalize a sample that is not the one it produced. */
export class SampleNotOwnedError extends AppError {}

/** Thrown when a sample name is already taken. */
export class SampleNameConflictError extends AppError {}

function mapSampleNameConflict(error: unknown): never {
	if (isUniqueViolation(error, ["legacy_samples_name_key"])) {
		throw new SampleNameConflictError("Sample name is already in use");
	}
	throw error;
}

function mapCreateConflict(error: unknown): never {
	// Another sample claimed one of the uploads after `lockUnclaimedUploads` checked.
	if (isUniqueViolation(error, ["sample_reads_upload_key"])) {
		throw new UploadReservedError();
	}
	return mapSampleNameConflict(error);
}

/** Thrown when a create or update references a label that does not exist. */
export class SampleLabelsNotFoundError extends AppError {}

/** Thrown when a create or update references a subtraction that does not exist. */
export class SampleSubtractionsNotFoundError extends AppError {}

/** Thrown when a rights or create request names a group that does not exist. */
export class SampleGroupNotFoundError extends AppError {}

/** Thrown when a sample is created for a run that does not exist. */
export class SampleRunNotFoundError extends AppError {}

/** Thrown when an upload is from an instrument that the user's groups don't own. */
export class SampleInstrumentForbiddenError extends AppError {}

/** Thrown when the `force_choice` policy requires a group and none was given. */
export class SampleGroupRequiredError extends AppError {}

/** Thrown when the same upload is supplied more than once to create a sample. */
export class SampleFileDuplicateError extends AppError {}

/**
 * The value a sample's child rows carry in their legacy `sample` text column:
 * the Mongo `_id` for anything migrated out of Mongo, the integer primary key
 * for everything since.
 *
 * This is row matching, not a storage key. `sample_id` is nullable on rows old
 * enough to predate it, so a query for a sample's reads or uploads has to
 * accept either column.
 */
export function sampleStorageId(
	sampleId: number,
	legacyId: string | null,
): string {
	return legacyId || String(sampleId);
}

/**
 * The ids of the uploads a sample claims, in the order the create request named
 * them.
 *
 * A read's name gives its position. Rows may be keyed by the integer id or the
 * legacy storage string depending on when the sample was created.
 */
async function getClaimedUploadIds(
	db: DbOrTx,
	sampleId: number,
	storageId: string,
): Promise<number[]> {
	const rows = await db
		.select({ uploadId: sampleReads.upload })
		.from(sampleReads)
		.where(
			or(
				eq(sampleReads.sample_id, sampleId),
				eq(sampleReads.sample, storageId),
			),
		)
		.orderBy(asc(sampleReads.name));

	return rows.map((row) => row.uploadId).filter((id) => id !== null);
}

const WORKFLOW_CONDITIONS = ["none", "pending", "ready"] as const;

/** A sample's derived workflow tags, keyed as the client consumes them. */
type WorkflowTags = {
	nuvs: boolean | string;
	pathoscope: boolean | string;
	workflows: SampleWorkflows;
};

// `None` (no analyses) is a `false` tag, a ready analysis is `true`, and an
// unfinished analysis is `"ip"` — the legacy top-level tag encoding.
function encodeTag(ready: boolean | undefined): boolean | string {
	if (ready === undefined) {
		return false;
	}
	return ready ? true : "ip";
}

function encodeWorkflows(readyByWorkflow: Map<string, boolean>): WorkflowTags {
	const workflows: SampleWorkflows = { nuvs: "none", pathoscope: "none" };

	for (const name of AnalysisWorkflow.options) {
		const ready = readyByWorkflow.get(name);
		if (ready !== undefined) {
			workflows[name] = ready ? "complete" : ("pending" as WorkflowState);
		}
	}

	return {
		nuvs: encodeTag(readyByWorkflow.get("nuvs")),
		pathoscope: encodeTag(readyByWorkflow.get("pathoscope")),
		workflows,
	};
}

const EMPTY_TAGS: WorkflowTags = encodeWorkflows(new Map());

// One `GROUP BY workflow, bool_or(ready)` query bounded to the page's sample
// ids, so the aggregation never scans the whole analyses table.
async function getWorkflowTagsBySample(
	db: DbOrTx,
	sampleIds: number[],
): Promise<Map<number, WorkflowTags>> {
	if (sampleIds.length === 0) {
		return new Map();
	}

	const rows = await db
		.select({
			sampleId: analyses.sample_id,
			workflow: analyses.workflow,
			ready: sql<boolean>`bool_or(${analyses.ready})`,
		})
		.from(analyses)
		.where(inArray(analyses.sample_id, sampleIds))
		.groupBy(analyses.sample_id, analyses.workflow);

	const readyBySample = new Map<number, Map<string, boolean>>();

	for (const row of rows) {
		if (row.sampleId == null) {
			continue;
		}
		const forSample = readyBySample.get(row.sampleId) ?? new Map();
		forSample.set(row.workflow, row.ready);
		readyBySample.set(row.sampleId, forSample);
	}

	return new Map(
		sampleIds.map((id) => [
			id,
			encodeWorkflows(readyBySample.get(id) ?? new Map()),
		]),
	);
}

async function getLabelsBySample(
	db: DbOrTx,
	sampleIds: number[],
): Promise<Map<number, LabelNested[]>> {
	if (sampleIds.length === 0) {
		return new Map();
	}

	const rows = await db
		.select({
			sampleId: legacySampleLabels.sample_id,
			id: labels.id,
			name: labels.name,
			color: labels.color,
			description: labels.description,
		})
		.from(legacySampleLabels)
		.innerJoin(labels, eq(labels.id, legacySampleLabels.label_id))
		.where(inArray(legacySampleLabels.sample_id, sampleIds))
		.orderBy(asc(legacySampleLabels.label_id));

	const bySample = new Map<number, LabelNested[]>();

	for (const row of rows) {
		const list = bySample.get(row.sampleId) ?? [];
		list.push({
			id: row.id,
			name: row.name ?? "",
			color: row.color ?? "",
			description: row.description ?? "",
		});
		bySample.set(row.sampleId, list);
	}

	return bySample;
}

// The sample's creation job, reduced to the embedded shape. Reuses the jobs
// data layer so a sample's job never disagrees with the jobs endpoints.
async function getSampleJobs(
	db: Db,
	jobIds: number[],
): Promise<Map<number, SampleJobNested>> {
	const jobs = await getJobs(db, jobIds);

	return new Map(
		jobs.map((job) => [
			job.id,
			{
				createdAt: job.createdAt,
				id: job.id,
				progress: job.progress,
				state: job.state,
				user: job.user,
				// `jobs.workflow` carries no constraint, so it arrives as free text.
				// A sample's job is always the `create_sample` job that built it.
				workflow: job.workflow as "create_sample",
			},
		]),
	);
}

async function getSubtractionsBySample(
	db: DbOrTx,
	sampleId: number,
): Promise<SubtractionNested[]> {
	return db
		.select({
			id: subtractions.id,
			name: subtractions.name,
			ready: subtractions.ready,
		})
		.from(legacySampleSubtractions)
		.innerJoin(
			subtractions,
			eq(subtractions.id, legacySampleSubtractions.subtraction_id),
		)
		.where(eq(legacySampleSubtractions.sample_id, sampleId))
		.orderBy(asc(legacySampleSubtractions.subtraction_id));
}

async function getReads(
	db: DbOrTx,
	sampleId: number,
	storageId: string,
): Promise<Read[]> {
	const rows = await db
		.select({
			read: sampleReads,
			upload: uploads,
			uploadUser: {
				id: users.id,
				username: selectSetUpUsername(users.username),
				kind: users.kind,
			},
		})
		.from(sampleReads)
		.leftJoin(uploads, eq(uploads.id, sampleReads.upload))
		.leftJoin(users, eq(users.id, uploads.userId))
		.where(
			or(
				eq(sampleReads.sample_id, sampleId),
				eq(sampleReads.sample, storageId),
			),
		)
		.orderBy(asc(sampleReads.id));

	// A read with no key is pending: its file does not exist yet.
	//
	// The download URL is the path the raw route in `./download` answers on, so
	// it is site-relative and the client links to it unmodified.
	return rows.flatMap(({ read, upload, uploadUser }) => {
		if (read.storage_key === null) {
			return [];
		}

		return {
			downloadUrl: `/samples/${sampleId}/reads/${read.name}`,
			id: read.id,
			name: read.name,
			nameOnDisk: read.name_on_disk,
			sample: sampleId,
			size: read.size ?? 0,
			storageKey: read.storage_key,
			upload:
				upload == null
					? null
					: {
							id: upload.id,
							name: upload.name ?? "",
							size: upload.size,
							uploadedAt: upload.uploadedAt,
							user: uploadUser?.id != null ? uploadUser : null,
						},
			uploadedAt: read.uploaded_at,
		};
	});
}

function mapMinimal(
	row: LegacySampleRow,
	sampleLabels: LabelNested[],
	tags: WorkflowTags,
	job: SampleJobNested | undefined,
	user: UserNested,
): SampleMinimal {
	return {
		createdAt: row.created_at,
		host: row.host,
		id: row.id,
		isolate: row.isolate,
		job,
		labels: sampleLabels,
		libraryType: row.library_type as LibraryType,
		name: row.name,
		notes: row.notes,
		nuvs: tags.nuvs,
		pathoscope: tags.pathoscope,
		ready: row.ready,
		user,
		workflows: tags.workflows,
	};
}

/** The sample's owner, for a query that inner-joins `users` on `user_id`. */
const ownerSelect = {
	id: users.id,
	username: selectSetUpUsername(users.username),
	kind: users.kind,
} as const;

/** Resolve a user id to the identity used for per-sample authorization. */
export async function resolveSampleActor(
	db: Db,
	userId: number,
): Promise<SampleActor> {
	const [userRows, groupRows] = await Promise.all([
		db
			.select({ role: users.administratorRole })
			.from(users)
			.where(eq(users.id, userId))
			.limit(1),
		db
			.select({ groupId: userGroups.groupId })
			.from(userGroups)
			.where(eq(userGroups.userId, userId)),
	]);

	return {
		userId,
		groupIds: groupRows.map((row) => row.groupId),
		isAdmin: userRows[0]?.role === "full",
	};
}

/** The `legacy_samples` columns {@link hasSampleRight} needs to resolve a right. */
type SampleRightsRow = {
	all_read: boolean;
	all_write: boolean;
	group_read: boolean;
	group_write: boolean;
	group_id: number | null;
	user_id: number;
};

/**
 * Whether `actor` holds `right` on a sample row. Shared by the samples and
 * analyses domains so a sample and the analyses on it never disagree about who
 * may read or write them.
 *
 * A full administrator and the sample's owner always hold every right;
 * otherwise `all_read`/`all_write` grant everyone and `group_read`/`group_write`
 * grant only members of the sample's group.
 */
export function hasSampleRight(
	row: SampleRightsRow,
	actor: SampleActor,
	right: SampleRight,
): boolean {
	if (actor.isAdmin || row.user_id === actor.userId) {
		return true;
	}

	const isGroupMember =
		row.group_id != null && actor.groupIds.includes(row.group_id);

	if (right === "read") {
		return row.all_read || (isGroupMember && row.group_read);
	}

	return row.all_write || (isGroupMember && row.group_write);
}

/**
 * The Postgres predicate scoping a list to the samples `actor` may read — the
 * WHERE-clause form of {@link hasSampleRight}. A full administrator sees every
 * sample. Returns `undefined` for an administrator so callers can omit the
 * clause entirely.
 */
export function sampleReadableFilter(actor: SampleActor): SQL | undefined {
	if (actor.isAdmin) {
		return undefined;
	}

	const clauses = [
		eq(legacySamples.all_read, true),
		eq(legacySamples.user_id, actor.userId),
	];

	if (actor.groupIds.length > 0) {
		clauses.push(
			and(
				eq(legacySamples.group_read, true),
				inArray(legacySamples.group_id, actor.groupIds),
			) as SQL,
		);
	}

	return or(...clauses);
}

// A correlated EXISTS on analyses for the enclosing sample row, optionally
// restricted to a ready state.
function existsAnalysis(db: Db, workflow: string, ready?: boolean): SQL {
	const conditions = [
		eq(analyses.sample_id, legacySamples.id),
		eq(analyses.workflow, workflow),
	];

	if (ready !== undefined) {
		conditions.push(eq(analyses.ready, ready));
	}

	return exists(
		db
			.select({ one: sql`1` })
			.from(analyses)
			.where(and(...conditions)),
	);
}

function composeWorkflowConditionFilter(
	db: Db,
	workflow: string,
	condition: string,
): SQL {
	if (condition === "ready") {
		return existsAnalysis(db, workflow, true);
	}

	if (condition === "pending") {
		return and(
			existsAnalysis(db, workflow),
			not(existsAnalysis(db, workflow, true)),
		) as SQL;
	}

	return not(existsAnalysis(db, workflow));
}

// Each `workflow:condition` pair becomes a correlated semi-join on analyses.
// Conditions for one workflow are ORed, different workflows ANDed. Pairs with an
// unknown workflow or condition are dropped, matching the old Mongo query.
function composeWorkflowFilter(db: Db, workflows: string[]): SQL | undefined {
	const conditionsByWorkflow = new Map<AnalysisWorkflow, Set<string>>();

	for (const value of workflows) {
		for (const pair of value.split(" ")) {
			const [workflow, condition] = pair.split(":");

			if (
				workflow !== undefined &&
				condition !== undefined &&
				(AnalysisWorkflow.options as readonly string[]).includes(workflow) &&
				(WORKFLOW_CONDITIONS as readonly string[]).includes(condition)
			) {
				const key = workflow as AnalysisWorkflow;
				const set = conditionsByWorkflow.get(key) ?? new Set();
				set.add(condition);
				conditionsByWorkflow.set(key, set);
			}
		}
	}

	if (conditionsByWorkflow.size === 0) {
		return undefined;
	}

	const clauses = [...conditionsByWorkflow].map(
		([workflow, conditions]) =>
			or(
				...[...conditions].map((condition) =>
					composeWorkflowConditionFilter(db, workflow, condition),
				),
			) as SQL,
	);

	return and(...clauses);
}

const SORT_COLUMNS = {
	createdAt: legacySamples.created_at,
	name: legacySamples.name,
	user: selectSetUpUsername(users.username),
} as const;

/**
 * The `ORDER BY` a sample list takes, defaulting to newest first.
 *
 * Offset pagination over a tied ordering can repeat or skip rows between pages,
 * and every sortable column has ties — two samples created in the same second,
 * two owned by the same user. The primary key breaks them, so the order is
 * total.
 */
function buildOrderBy(sort: SampleSort | undefined) {
	const order = sort?.direction === "ascending" ? asc : desc;
	const column = sort ? SORT_COLUMNS[sort.field] : legacySamples.created_at;

	return [order(column), order(legacySamples.id)];
}

export async function findSamples(
	db: Db,
	options: FindSamplesOptions,
	actor: SampleActor,
): Promise<SampleSearchResult> {
	const baseFilter = sampleReadableFilter(actor);

	const narrowing: SQL[] = [];

	if (options.term) {
		narrowing.push(ilike(legacySamples.name, toSearchPattern(options.term)));
	}

	if (options.users.length > 0) {
		narrowing.push(inArray(legacySamples.user_id, options.users));
	}

	if (options.labels.length > 0) {
		narrowing.push(
			inArray(
				legacySamples.id,
				db
					.select({ id: legacySampleLabels.sample_id })
					.from(legacySampleLabels)
					.where(inArray(legacySampleLabels.label_id, options.labels)),
			),
		);
	}

	if (options.groups.length > 0) {
		narrowing.push(inArray(legacySamples.group_id, options.groups));
	}

	if (options.runId !== undefined) {
		narrowing.push(eq(legacySamples.run_id, options.runId));
	}

	if (options.createdAfter) {
		narrowing.push(gte(legacySamples.created_at, options.createdAfter));
	}

	if (options.createdBefore) {
		narrowing.push(lt(legacySamples.created_at, options.createdBefore));
	}

	const workflowFilter = composeWorkflowFilter(db, options.workflows);
	if (workflowFilter) {
		narrowing.push(workflowFilter);
	}

	const where =
		narrowing.length > 0 ? and(baseFilter, ...narrowing) : baseFilter;

	const [totalRows, foundRows, rows] = await Promise.all([
		db.select({ value: count() }).from(legacySamples).where(baseFilter),
		// Without a narrowing filter the found count equals the total count, so
		// skip the redundant query and reuse totalCount below.
		narrowing.length > 0
			? db.select({ value: count() }).from(legacySamples).where(where)
			: undefined,
		// The owner joins onto the sample row; the collection relationships fan
		// out below, batched by the page's sample ids.
		db
			.select({
				sample: legacySamples,
				owner: ownerSelect,
			})
			.from(legacySamples)
			.innerJoin(users, eq(users.id, legacySamples.user_id))
			.where(where)
			.orderBy(...buildOrderBy(options.sort))
			.offset(getPageOffset(options.page, options.perPage))
			.limit(options.perPage),
	]);

	const totalCount = totalRows[0]?.value ?? 0;
	const foundCount = foundRows ? (foundRows[0]?.value ?? 0) : totalCount;

	const sampleIds = rows.map(({ sample }) => sample.id);
	const jobIds = [
		...new Set(
			rows
				.map(({ sample }) => sample.job_id)
				.filter((id): id is number => id != null),
		),
	];

	const [labelsBySample, tagsBySample, jobsById] = await Promise.all([
		getLabelsBySample(db, sampleIds),
		getWorkflowTagsBySample(db, sampleIds),
		getSampleJobs(db, jobIds),
	]);

	return {
		foundCount,
		totalCount,
		page: options.page,
		perPage: options.perPage,
		pageCount: getPageCount(foundCount, options.perPage),
		items: rows.map(({ sample, owner }) =>
			mapMinimal(
				sample,
				labelsBySample.get(sample.id) ?? [],
				tagsBySample.get(sample.id) ?? EMPTY_TAGS,
				sample.job_id != null
					? (jobsById.get(sample.job_id) ?? undefined)
					: undefined,
				owner,
			),
		),
	};
}

/**
 * Count the samples of a run that `actor` may not read.
 *
 * Only the number may reach the actor, because everything else about these
 * samples is hidden from them.
 */
export async function countUnreadableRunSamples(
	db: Db,
	runId: number,
	actor: SampleActor,
): Promise<number> {
	const readable = sampleReadableFilter(actor);

	if (!readable) {
		return 0;
	}

	// Subtract instead of negating the filter, which is null, not false, for some
	// samples without a group. One statement keeps both counts on one snapshot.
	const [row] = await db
		.select({
			total: count(),
			readable: sql`count(*) filter (where ${readable})`.mapWith(Number),
		})
		.from(legacySamples)
		.where(eq(legacySamples.run_id, runId));

	return row ? row.total - row.readable : 0;
}

/**
 * Record that a user opened a sample, for the "recently viewed" dashboard card.
 *
 * One row per (user, sample): a repeat view bumps `viewed_at` in place rather
 * than inserting a second row, so the history a user accumulates never grows
 * past one row per sample they have seen.
 */
export async function recordSampleView(
	db: Db,
	userId: number,
	sampleId: number,
): Promise<void> {
	await db
		.insert(sampleViews)
		.values({ user_id: userId, sample_id: sampleId, viewed_at: sql`now()` })
		.onConflictDoUpdate({
			target: [sampleViews.user_id, sampleViews.sample_id],
			set: { viewed_at: sql`now()` },
		});
}

/**
 * The samples a user has most recently viewed, newest first.
 *
 * Scoped to what the caller may still read, so a sample they viewed but whose
 * rights were since revoked drops out. Shares {@link findSamples}'s minimal
 * shape, so the dashboard renders a viewed row exactly like a created one.
 */
export async function findRecentlyViewedSamples(
	db: Db,
	userId: number,
	perPage: number,
	actor: SampleActor,
): Promise<SampleSearchResult> {
	const readable = sampleReadableFilter(actor);
	const scope = and(eq(sampleViews.user_id, userId), readable);

	const [totalRows, rows] = await Promise.all([
		db
			.select({ value: count() })
			.from(sampleViews)
			.innerJoin(legacySamples, eq(legacySamples.id, sampleViews.sample_id))
			.where(scope),
		db
			.select({
				sample: legacySamples,
				owner: ownerSelect,
			})
			.from(sampleViews)
			.innerJoin(legacySamples, eq(legacySamples.id, sampleViews.sample_id))
			.innerJoin(users, eq(users.id, legacySamples.user_id))
			.where(scope)
			.orderBy(desc(sampleViews.viewed_at))
			.limit(perPage),
	]);

	const totalCount = totalRows[0]?.value ?? 0;

	const sampleIds = rows.map(({ sample }) => sample.id);
	const jobIds = [
		...new Set(
			rows
				.map(({ sample }) => sample.job_id)
				.filter((id): id is number => id != null),
		),
	];

	const [labelsBySample, tagsBySample, jobsById] = await Promise.all([
		getLabelsBySample(db, sampleIds),
		getWorkflowTagsBySample(db, sampleIds),
		getSampleJobs(db, jobIds),
	]);

	return {
		foundCount: totalCount,
		totalCount,
		page: 1,
		perPage,
		pageCount: getPageCount(totalCount, perPage),
		items: rows.map(({ sample, owner }) =>
			mapMinimal(
				sample,
				labelsBySample.get(sample.id) ?? [],
				tagsBySample.get(sample.id) ?? EMPTY_TAGS,
				sample.job_id != null
					? (jobsById.get(sample.job_id) ?? undefined)
					: undefined,
				owner,
			),
		),
	};
}

export async function listSampleGroups(
	db: Db,
	actor: SampleActor,
): Promise<GroupMinimal[]> {
	return db
		.selectDistinct(groupMinimalColumns)
		.from(groups)
		.innerJoin(legacySamples, eq(legacySamples.group_id, groups.id))
		.where(sampleReadableFilter(actor))
		.orderBy(asc(groups.name));
}

export async function getSample(db: Db, sampleId: number): Promise<Sample> {
	// The owner and group are one-to-one, so they join onto the sample row; the
	// collection relationships (labels, subtractions, reads, analyses) are
	// separate result sets that fan out below.
	const [row] = await db
		.select({
			sample: legacySamples,
			owner: ownerSelect,
			group: { id: groups.id, name: groups.name, legacyId: groups.legacyId },
			run: { id: runs.id, name: runs.name },
		})
		.from(legacySamples)
		.innerJoin(users, eq(users.id, legacySamples.user_id))
		.leftJoin(groups, eq(groups.id, legacySamples.group_id))
		.leftJoin(runs, eq(runs.id, legacySamples.run_id))
		.where(eq(legacySamples.id, sampleId))
		.limit(1);

	if (!row) {
		throw new SampleNotFoundError();
	}

	const { sample, owner, group: groupRow, run } = row;

	const jobIds = sample.job_id != null ? [sample.job_id] : [];
	const storageId = sampleStorageId(sampleId, sample.legacy_id);

	const [labelsBySample, tagsBySample, jobsById, sampleSubtractions, reads] =
		await Promise.all([
			getLabelsBySample(db, [sampleId]),
			getWorkflowTagsBySample(db, [sampleId]),
			getSampleJobs(db, jobIds),
			getSubtractionsBySample(db, sampleId),
			getReads(db, sampleId, storageId),
		]);

	const minimal = mapMinimal(
		sample,
		labelsBySample.get(sampleId) ?? [],
		tagsBySample.get(sampleId) ?? EMPTY_TAGS,
		sample.job_id != null
			? (jobsById.get(sample.job_id) ?? undefined)
			: undefined,
		owner,
	);

	return {
		...minimal,
		allRead: sample.all_read,
		allWrite: sample.all_write,
		format: sample.format,
		group: groupRow,
		groupRead: sample.group_read,
		groupWrite: sample.group_write,
		hold: sample.hold,
		isLegacy: sample.is_legacy,
		locale: sample.locale,
		paired: reads.length === 2,
		quality: (sample.quality as Quality | null) ?? null,
		reads,
		run,
		subtractions: sampleSubtractions,
	};
}

/**
 * Resolve the uploads a sample was created from, in the order the create
 * request named them.
 *
 * These are the raw reads `create_sample` normalizes, and the only files a
 * sample has before it is finalized: its `sample_reads` rows are pending. It is
 * not folded into {@link getSample}: an upload's `storage_key` must not be
 * returned.
 *
 * **The order is the link.** The workflow names the files it writes by the
 * position of their uploads here, and {@link createSample} named the pending
 * reads by that same order. A caller that reorders them writes `reads_2.fq.gz`
 * from the first upload.
 *
 * Deleted uploads are excluded, so a sample finalized once resolves none of
 * them. Every column here is nullable, so the fields are handed back as they
 * stand: a row without a `storageKey` has no object, and the caller must
 * refuse it.
 */
export async function getSampleUploads(
	db: DbOrTx,
	sampleId: number,
): Promise<SampleUploadFile[]> {
	const [sample] = await db
		.select({ legacyId: legacySamples.legacy_id })
		.from(legacySamples)
		.where(eq(legacySamples.id, sampleId))
		.limit(1);

	if (!sample) {
		return [];
	}

	const uploadIds = await getClaimedUploadIds(
		db,
		sampleId,
		sampleStorageId(sampleId, sample.legacyId),
	);

	if (uploadIds.length === 0) {
		return [];
	}

	const rows = await db
		.select({
			id: uploads.id,
			name: uploads.name,
			size: uploads.size,
			storageKey: uploads.storageKey,
		})
		.from(uploads)
		.where(and(inArray(uploads.id, uploadIds), whereUploadNotDeleted()));

	return rows.sort((a, b) => uploadIds.indexOf(a.id) - uploadIds.indexOf(b.id));
}

/**
 * The owner user id of a sample, or `null` when the sample does not exist — the
 * rights-mutation gate treats that as "not found".
 */
export async function getSampleOwnerId(
	db: Db,
	sampleId: number,
): Promise<number | null> {
	const [row] = await db
		.select({ userId: legacySamples.user_id })
		.from(legacySamples)
		.where(eq(legacySamples.id, sampleId))
		.limit(1);

	return row?.userId ?? null;
}

/**
 * Whether `actor` holds `right` on the sample, resolving the row first.
 *
 * A lookup for a nonexistent sample returns `true`, so the caller's subsequent
 * fetch produces the 404 rather than this returning a misleading 403.
 */
export async function checkSampleRight(
	db: Db,
	sampleId: number,
	actor: SampleActor,
	right: SampleRight,
): Promise<boolean> {
	const [row] = await db
		.select({
			all_read: legacySamples.all_read,
			all_write: legacySamples.all_write,
			group_read: legacySamples.group_read,
			group_write: legacySamples.group_write,
			group_id: legacySamples.group_id,
			user_id: legacySamples.user_id,
		})
		.from(legacySamples)
		.where(eq(legacySamples.id, sampleId))
		.limit(1);

	if (!row) {
		return true;
	}

	return hasSampleRight(row, actor, right);
}

/** A sample read file's storage key and the filename it downloads as. */
export type SampleReadDownload = {
	filename: string;
	storageKey: string;
};

/**
 * The storage key and download filename of one of a sample's read files, or
 * `null` when the sample has no read by that name.
 *
 * The row is matched on `name`, which is what the URL carries, and the key is
 * then read off that row. Nothing is composed from the caller's input, so a
 * filename carrying path segments names no object.
 *
 * The file downloads under the name derived from the sample, which is the name
 * the client shows in its link.
 */
export async function getSampleReadDownload(
	db: DbOrTx,
	sampleId: number,
	filename: string,
): Promise<SampleReadDownload | null> {
	const [sample] = await db
		.select({ legacy_id: legacySamples.legacy_id, name: legacySamples.name })
		.from(legacySamples)
		.where(eq(legacySamples.id, sampleId))
		.limit(1);

	if (!sample) {
		return null;
	}

	const storageId = sampleStorageId(sampleId, sample.legacy_id);

	const [read] = await db
		.select({ storageKey: sampleReads.storage_key })
		.from(sampleReads)
		.where(
			and(
				or(
					eq(sampleReads.sample_id, sampleId),
					eq(sampleReads.sample, storageId),
				),
				eq(sampleReads.name, filename),
			),
		)
		.limit(1);

	if (!read?.storageKey) {
		return null;
	}

	return {
		filename: getReadDownloadName(sample.name, filename),
		storageKey: read.storageKey,
	};
}

async function checkLabelsExist(db: DbOrTx, labelIds: number[]): Promise<void> {
	if (labelIds.length === 0) {
		return;
	}

	const rows = await db
		.select({ id: labels.id })
		.from(labels)
		.where(inArray(labels.id, labelIds));

	const found = new Set(rows.map((row) => row.id));
	const missing = labelIds.filter((id) => !found.has(id));

	if (missing.length > 0) {
		throw new SampleLabelsNotFoundError(
			`Labels do not exist: ${missing.join(", ")}`,
		);
	}
}

async function checkRunExists(
	db: DbOrTx,
	runId: number | null | undefined,
): Promise<void> {
	if (runId == null) {
		return;
	}

	const [row] = await db
		.select({ id: runs.id })
		.from(runs)
		.where(eq(runs.id, runId));

	if (!row) {
		throw new SampleRunNotFoundError(`Run does not exist: ${runId}`);
	}
}

async function checkSubtractionsExist(
	db: DbOrTx,
	subtractionIds: number[],
): Promise<void> {
	if (subtractionIds.length === 0) {
		return;
	}

	const rows = await db
		.select({ id: subtractions.id })
		.from(subtractions)
		.where(inArray(subtractions.id, subtractionIds));

	const found = new Set(rows.map((row) => row.id));
	const missing = subtractionIds.filter((id) => !found.has(id));

	if (missing.length > 0) {
		throw new SampleSubtractionsNotFoundError(
			`Subtractions do not exist: ${missing.join(",")}`,
		);
	}
}

async function resolveCreateGroup(
	db: Db,
	values: CreateSampleValues,
	sampleGroup: string,
): Promise<number | null> {
	if (sampleGroup === "force_choice") {
		if (values.group == null) {
			throw new SampleGroupRequiredError(
				"Group value required for sample creation",
			);
		}

		const [group] = await db
			.select({ id: groups.id })
			.from(groups)
			.where(eq(groups.id, values.group))
			.limit(1);

		if (!group) {
			throw new SampleGroupNotFoundError("Group does not exist");
		}

		return group.id;
	}

	if (sampleGroup === "users_primary_group") {
		const [row] = await db
			.select({ groupId: userGroups.groupId })
			.from(userGroups)
			.where(
				and(eq(userGroups.userId, values.userId), eq(userGroups.primary, true)),
			)
			.limit(1);

		return row?.groupId ?? null;
	}

	return null;
}

/** Fetch the instrument and run that each upload's header identifies. */
async function fetchUploadOrigins(
	db: DbOrTx,
	uploadIds: number[],
): Promise<{ instrumentId: number | null; runId: number | null }[]> {
	if (uploadIds.length === 0) {
		return [];
	}

	return db
		.select({ instrumentId: instruments.id, runId: runs.id })
		.from(uploads)
		.leftJoin(instruments, whereInstrumentOfUpload())
		.leftJoin(runs, whereRunOfUpload())
		.where(inArray(uploads.id, uploadIds));
}

async function checkCanCreateFromInstruments(
	db: DbOrTx,
	userId: number,
	instrumentIds: (number | null)[],
): Promise<void> {
	for (const instrumentId of new Set(instrumentIds)) {
		if (
			instrumentId !== null &&
			!(await canCreateFromInstrument(db, userId, instrumentId))
		) {
			throw new SampleInstrumentForbiddenError();
		}
	}
}

/** The run shared by every upload, or `null` if any has another or none. */
function getSharedRunId(origins: { runId: number | null }[]): number | null {
	const [first, ...rest] = origins.map(({ runId }) => runId);

	return first !== undefined && rest.every((runId) => runId === first)
		? first
		: null;
}

/**
 * Create a sample with the job that produces its reads.
 *
 * Each upload gets a pending `sample_reads` row, which names the upload and has
 * no storage key until {@link finalizeSample} completes it. That row is also the
 * sample's claim on the upload.
 *
 * An upload from an instrument owned by groups can only be used by a member of
 * one of them; anyone else gets a {@link SampleInstrumentForbiddenError}.
 */
export async function createSample(
	db: Db,
	values: CreateSampleValues,
): Promise<Sample> {
	const settings = await getSettings(db);

	await Promise.all([
		checkLabelsExist(db, values.labels),
		checkRunExists(db, values.runId),
		checkSubtractionsExist(db, values.subtractions),
	]);

	if (new Set(values.files).size !== values.files.length) {
		throw new SampleFileDuplicateError("File is duplicated");
	}

	const groupId = await resolveCreateGroup(db, values, settings.sampleGroup);

	const create = db.transaction(async (tx) => {
		// Claim uploads and create the job inside the sample's transaction so
		// everything commits atomically: a runner must not claim the job before
		// the sample row it derives its arguments from exists.
		await lockUnclaimedUploads(tx, values.files);

		const origins = await fetchUploadOrigins(tx, values.files);

		await checkCanCreateFromInstruments(
			tx,
			values.userId,
			origins.map(({ instrumentId }) => instrumentId),
		);

		const jobId = await createJob(tx, "create_sample", values.userId);

		const sample = takeFirstOrThrow(
			await tx
				.insert(legacySamples)
				.values({
					all_read: settings.sampleAllRead,
					all_write: settings.sampleAllWrite,
					created_at: new Date(),
					format: "fastq",
					group_id: groupId,
					group_read: settings.sampleGroupRead,
					group_write: settings.sampleGroupWrite,
					hold: true,
					host: values.host,
					is_legacy: false,
					isolate: values.isolate,
					job_id: jobId,
					library_type: values.libraryType,
					locale: values.locale,
					name: values.name,
					notes: values.notes,
					paired: values.files.length === 2,
					quality: null,
					ready: false,
					run_id:
						values.runId === undefined ? getSharedRunId(origins) : values.runId,
					user_id: values.userId,
				})
				.returning({ id: legacySamples.id }),
		);

		const sampleId = sample.id;

		if (values.labels.length > 0) {
			await tx.insert(legacySampleLabels).values(
				values.labels.map((labelId) => ({
					sample_id: sampleId,
					label_id: labelId,
				})),
			);
		}

		if (values.subtractions.length > 0) {
			await tx.insert(legacySampleSubtractions).values(
				values.subtractions.map((subtractionId) => ({
					sample_id: sampleId,
					subtraction_id: subtractionId,
				})),
			);
		}

		if (values.files.length > 0) {
			await tx.insert(sampleReads).values(
				values.files.map((uploadId, index) => {
					const name = `reads_${index + 1}.fq.gz`;

					return {
						sample: String(sampleId),
						sample_id: sampleId,
						name,
						name_on_disk: name,
						upload: uploadId,
					};
				}),
			);
		}

		return { sampleId, jobId };
	});
	const { sampleId, jobId } = await create.catch(mapCreateConflict);

	await emit("jobs", jobId, "create");
	await emit("samples", sampleId, "create");

	return getSample(db, sampleId);
}

export async function updateSample(
	db: Db,
	sampleId: number,
	values: UpdateSampleValues,
): Promise<Sample> {
	const [existing] = await db
		.select({ id: legacySamples.id })
		.from(legacySamples)
		.where(eq(legacySamples.id, sampleId))
		.limit(1);

	if (!existing) {
		throw new SampleNotFoundError();
	}

	const checks: Promise<void>[] = [];

	if (values.labels !== undefined) {
		checks.push(checkLabelsExist(db, values.labels));
	}
	if (values.subtractions !== undefined) {
		checks.push(checkSubtractionsExist(db, values.subtractions));
	}

	await Promise.all(checks);

	const scalars: Partial<
		Pick<LegacySampleRow, "name" | "host" | "isolate" | "locale" | "notes">
	> = {};

	if (values.name !== undefined) {
		scalars.name = values.name;
	}
	if (values.host !== undefined) {
		scalars.host = values.host;
	}
	if (values.isolate !== undefined) {
		scalars.isolate = values.isolate;
	}
	if (values.locale !== undefined) {
		scalars.locale = values.locale;
	}
	if (values.notes !== undefined) {
		scalars.notes = values.notes;
	}

	const update = db.transaction(async (tx) => {
		if (Object.keys(scalars).length > 0) {
			await tx
				.update(legacySamples)
				.set(scalars)
				.where(eq(legacySamples.id, sampleId));
		}

		if (values.labels !== undefined) {
			await tx
				.delete(legacySampleLabels)
				.where(eq(legacySampleLabels.sample_id, sampleId));

			if (values.labels.length > 0) {
				await tx.insert(legacySampleLabels).values(
					values.labels.map((labelId) => ({
						sample_id: sampleId,
						label_id: labelId,
					})),
				);
			}
		}

		if (values.subtractions !== undefined) {
			await tx
				.delete(legacySampleSubtractions)
				.where(eq(legacySampleSubtractions.sample_id, sampleId));

			if (values.subtractions.length > 0) {
				await tx.insert(legacySampleSubtractions).values(
					values.subtractions.map((subtractionId) => ({
						sample_id: sampleId,
						subtraction_id: subtractionId,
					})),
				);
			}
		}
	});
	await update.catch(mapSampleNameConflict);

	await emit("samples", sampleId, "update");

	return getSample(db, sampleId);
}

export async function updateSampleRights(
	db: Db,
	sampleId: number,
	data: SampleRightsUpdate,
): Promise<Sample> {
	const [existing] = await db
		.select({ id: legacySamples.id })
		.from(legacySamples)
		.where(eq(legacySamples.id, sampleId))
		.limit(1);

	if (!existing) {
		throw new SampleNotFoundError();
	}

	const scalars: Partial<
		Pick<
			LegacySampleRow,
			"all_read" | "all_write" | "group_read" | "group_write" | "group_id"
		>
	> = {};

	if (data.allRead !== undefined) {
		scalars.all_read = data.allRead;
	}
	if (data.allWrite !== undefined) {
		scalars.all_write = data.allWrite;
	}
	if (data.groupRead !== undefined) {
		scalars.group_read = data.groupRead;
	}
	if (data.groupWrite !== undefined) {
		scalars.group_write = data.groupWrite;
	}

	if ("group" in data) {
		let groupId: number | null = null;

		if (data.group != null && data.group !== "none") {
			const [group] = await db
				.select({ id: groups.id })
				.from(groups)
				.where(
					typeof data.group === "number"
						? eq(groups.id, data.group)
						: eq(groups.legacyId, data.group),
				)
				.limit(1);

			if (!group) {
				throw new SampleGroupNotFoundError("Group does not exist");
			}

			groupId = group.id;
		}

		scalars.group_id = groupId;
	}

	if (Object.keys(scalars).length > 0) {
		await db
			.update(legacySamples)
			.set(scalars)
			.where(eq(legacySamples.id, sampleId));
	}

	await emit("samples", sampleId, "update");

	return getSample(db, sampleId);
}

/**
 * Record the reads a create_sample job produced and flip the sample ready.
 *
 * The parent update is conditional on `job_id = jobId AND ready = false` and its
 * row count checked, so a retry or a racing second call is a
 * {@link SampleAlreadyFinalizedError} rather than a second set of reads rows. A
 * sample that does not exist is a {@link SampleNotFoundError}, and one produced
 * by another job — or by no job at all — is a {@link SampleNotOwnedError}.
 *
 * The ownership predicate rides on the `UPDATE` rather than a read before it, so
 * there is no window between the check and the write. The fallback `SELECT` that
 * already told a missing row from a finalized one reads `job_id` too and answers
 * in that order: gone, then not yours, then already done — a sample a job does
 * not own never reports its state.
 *
 * **A pending read is completed, not duplicated.** A read whose row already
 * exists, matched by name, takes the file's key, size and upload time. It keeps
 * the upload that {@link createSample} gave it, and a runner has no field with
 * which to name another sample's upload. A read with no pending row is inserted
 * without an upload.
 *
 * **The input uploads are deleted, blobs and all.** The alternative is worse
 * than it looks: a deleted upload already means the bytes are gone everywhere
 * else, and a deleted row that still names a live object is invisible to the UI
 * *and* to any orphan sweep, because the object is named by a row. That leaks
 * one full duplicate of every sample's reads, permanently.
 * The unique constraint on `sample_reads.upload` lets only one sample claim an
 * upload, so no other row can name those bytes.
 *
 * The rows are marked inside the transaction and the objects deleted after it
 * commits, so a storage failure cannot fail a finalize that has already
 * happened. The rows stay, without a `storage_key`, until the sample is
 * deleted. A failed object deletion keeps its key for the upload sweep.
 */
export async function finalizeSample(
	db: Db,
	storage: StorageBackend,
	logger: Logger,
	sampleId: number,
	jobId: number,
	values: FinalizeSampleValues,
): Promise<Sample> {
	const uploadIds = await db.transaction(async (tx) => {
		const [updated] = await tx
			.update(legacySamples)
			.set({ quality: values.quality, ready: true })
			.where(
				and(
					eq(legacySamples.id, sampleId),
					eq(legacySamples.job_id, jobId),
					eq(legacySamples.ready, false),
				),
			)
			.returning({ id: legacySamples.id, legacyId: legacySamples.legacy_id });

		if (!updated) {
			const [row] = await tx
				.select({ jobId: legacySamples.job_id })
				.from(legacySamples)
				.where(eq(legacySamples.id, sampleId))
				.limit(1);

			if (!row) {
				throw new SampleNotFoundError();
			}

			if (row.jobId !== jobId) {
				throw new SampleNotOwnedError();
			}

			throw new SampleAlreadyFinalizedError();
		}

		const storageId = sampleStorageId(sampleId, updated.legacyId);

		const uploadIds = await getClaimedUploadIds(tx, sampleId, storageId);

		const now = new Date();

		await Promise.all(
			values.files.map(async (file) => {
				const [pending] = await tx
					.update(sampleReads)
					.set({
						name_on_disk: file.name,
						size: file.size,
						storage_key: file.storageKey,
						uploaded_at: now,
					})
					.where(
						and(
							or(
								eq(sampleReads.sample_id, sampleId),
								eq(sampleReads.sample, storageId),
							),
							eq(sampleReads.name, file.name),
						),
					)
					.returning({ id: sampleReads.id });

				if (pending) {
					return;
				}

				await tx.insert(sampleReads).values({
					// The dead legacy prefix column, still `NOT NULL`. It holds the
					// sample's primary key and nothing reads it.
					sample: String(sampleId),
					sample_id: sampleId,
					name: file.name,
					name_on_disk: file.name,
					size: file.size,
					storage_key: file.storageKey,
					uploaded_at: now,
				});
			}),
		);

		if (uploadIds.length === 0) {
			return [];
		}

		await tx
			.update(uploads)
			.set({ deletedAt: now })
			.where(and(inArray(uploads.id, uploadIds), whereUploadNotDeleted()));

		return uploadIds;
	});

	// Committed, so a storage failure cannot fail the finalize. The sample still
	// references the rows, so only the objects and the keys go.
	await purgeDeletedUploads(db, storage, logger, uploadIds);

	await emit("samples", sampleId, "update");

	return getSample(db, sampleId);
}

/**
 * Delete a sample with its analyses, reads, and stored objects.
 *
 * The uploads of a finalized sample are already marked as deleted, so their
 * rows go when the sample's references to them go. The uploads of an
 * unfinalized sample are not deleted, so they return to the user's list.
 */
export async function deleteSample(
	db: Db,
	storage: StorageBackend,
	logger: Logger,
	sampleId: number,
): Promise<Sample> {
	const [row] = await db
		.select({ id: legacySamples.id, legacy_id: legacySamples.legacy_id })
		.from(legacySamples)
		.where(eq(legacySamples.id, sampleId))
		.limit(1);

	if (!row) {
		throw new SampleNotFoundError();
	}

	// Capture the full sample for the return value before its rows are removed.
	const sample = await getSample(db, sampleId);

	const storageId = sampleStorageId(sampleId, row.legacy_id);

	const uploadIds = await getClaimedUploadIds(db, sampleId, storageId);

	// The FK cascade only covers two of these relationships, so every table is
	// deleted explicitly. Rows may be keyed by the integer id or the legacy
	// storage string depending on when the sample was created.
	const storageKeys = await db.transaction(async (tx) => {
		// Every key has to be read before its row goes. Analysis files are reached
		// through the sample's analyses, whose rows cascade them away, so they are
		// collected here rather than by `deleteAnalysis`.
		const keyRows = await Promise.all([
			tx
				.select({ key: sampleReads.storage_key })
				.from(sampleReads)
				.where(
					or(
						eq(sampleReads.sample_id, sampleId),
						eq(sampleReads.sample, storageId),
					),
				),
			tx
				.select({ key: analysisFiles.storage_key })
				.from(analysisFiles)
				.innerJoin(analyses, eq(analyses.id, analysisFiles.analysis_id))
				.where(eq(analyses.sample_id, sampleId)),
		]);

		const keys = keyRows
			.flat()
			.map(({ key }) => key)
			.filter((key) => key !== null);

		await tx.delete(analyses).where(eq(analyses.sample_id, sampleId));
		await tx
			.delete(sampleReads)
			.where(
				or(
					eq(sampleReads.sample_id, sampleId),
					eq(sampleReads.sample, storageId),
				),
			);

		const deleted = await tx
			.delete(legacySamples)
			.where(eq(legacySamples.id, sampleId))
			.returning({ id: legacySamples.id });

		if (deleted.length === 0) {
			throw new SampleNotFoundError();
		}

		return keys;
	});

	// Only objects a row named are removed. Anything written before keys were
	// recorded — a migrated analysis's result blobs, above all — is unreachable
	// from here and is left for the orphan sweep.
	for (const failure of await deleteKeys(storage, storageKeys)) {
		logger.error(
			{ sampleId, key: failure.key, err: failure.error },
			"storage cleanup failed; file orphaned",
		);
	}

	await purgeDeletedUploads(db, storage, logger, uploadIds);

	await emit("samples", sampleId, "delete");

	return sample;
}
