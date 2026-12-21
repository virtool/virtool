import {
	type Account,
	type AccountSecurity,
	type AccountSettings,
	ADMINISTRATOR_ROLES,
	type AdministeredUserDetail,
	type AdministeredUserSearchResult,
	type AdministratorRole,
	type AdministratorRoleName,
	AVATAR_SOURCES,
	type AvatarSource,
	emptyPermissions,
	isJobUsername,
	normalizeEmail,
	normalizeUsername,
	PATHOSCOPE_COLUMNS,
	type PathoscopeColumn,
	PERMISSION_NAMES,
	type Permissions,
	REFERENCE_EXPORT_FASTA_HEADERS,
	REFERENCE_EXPORT_TABLE_FORMATS,
	type ReferenceExportFastaHeader,
	type ReferenceExportTableFormat,
	type SetUpUser,
	type SortDirection,
	TIME_FORMATS,
	type TimeFormat,
	type User,
	type UserNested,
	type UserRoleFilter,
	type UserSearchResult,
	type UserSortField,
	type UserStatus,
} from "@virtool/contracts";
import {
	and,
	asc,
	count,
	desc,
	eq,
	ilike,
	inArray,
	isNotNull,
	isNull,
	lt,
	notInArray,
	or,
	type SQL,
	sql,
} from "drizzle-orm";
import { claimEmail } from "../auth/email";
import { queueEmailVerificationInTransaction } from "../auth/emailVerification";
import { CREDENTIAL_PROVIDER_ID, updateAuthPassword } from "../auth/identity";
import { hashPassword, verifyPassword } from "../auth/password";
import { queuePasswordChangedEmail } from "../auth/securityEmail";
import {
	invalidateUserSetupSessions,
	invalidateUserSetupTokens,
	lockUserSetupCredentials,
	supersedeSetupTokens,
} from "../auth/setup";
import type { Keyring } from "../crypto/keyring";
import { isForeignKeyViolation, isUniqueViolation } from "../db/errors";
import { getPageCount, getPageOffset } from "../db/pagination";
import type { Db, DbOrTx } from "../db/pg";
import { takeFirstOrThrow } from "../db/rows";
import { authAccounts, authSessions } from "../db/schema/auth";
import {
	groups as groupsTable,
	userGroups as userGroupsTable,
} from "../db/schema/groups";
import { settings as settingsTable } from "../db/schema/settings";
import { setupTokens } from "../db/schema/setup";
import { type UserRow, users as usersTable } from "../db/schema/users";
import { toSearchPattern } from "../db/search";
import { AppError } from "../errors";
import { emit } from "../events/emit";
import { assertFullAdministratorRemains } from "./administrators";
import { grantablePrincipalFilter, humanPrincipalFilter } from "./principals";
import { getUserIdentity, selectSetUpUsername } from "./username";

/**
 * {@link AccountSettings} as it is stored in the `users.settings` JSONB column.
 *
 * snake_case, and byte-compatible with the blobs already stored against every
 * account that exists today. **Never returned from a read, and never written
 * from a model value**: map with {@link fromStoredAccountSettings} and
 * {@link toStoredAccountSettings} instead.
 *
 * The column is typed `Record<string, unknown>` and was previously read with a
 * blind cast, so nothing but this mapper stands between a rename on this side
 * and every existing user's preferences silently reading `undefined`.
 */
function isPathoscopeColumns(value: unknown): value is PathoscopeColumn[] {
	return (
		Array.isArray(value) &&
		value.length > 0 &&
		new Set(value).size === value.length &&
		value.every((column) => PATHOSCOPE_COLUMNS.includes(column))
	);
}

type StoredAccountSettings = {
	pathoscope_columns: PathoscopeColumn[];
	/** Stored under its older name; the model calls it `preferAcronym`. */
	prefer_abbreviation: boolean;
	quick_analyze_workflow: "nuvs" | "pathoscope";
	reference_export_fasta_header: ReferenceExportFastaHeader;
	reference_export_table_format: ReferenceExportTableFormat;
	show_ids: boolean;
	show_versions: boolean;
	skip_quick_analyze_dialog: boolean;
	time_format: TimeFormat;
	avatar_source: AvatarSource;
};

/**
 * Map the stored blob to the camelCase model.
 *
 * Every field falls back to its default rather than trusting the column: the
 * blob is untyped `jsonb`, and a row written by an older release may be missing
 * a key this side now expects.
 */
function fromStoredAccountSettings(stored: unknown): AccountSettings {
	const blob = (stored ?? {}) as Partial<StoredAccountSettings>;

	return {
		pathoscopeColumns: isPathoscopeColumns(blob.pathoscope_columns)
			? blob.pathoscope_columns
			: DEFAULT_USER_SETTINGS.pathoscopeColumns,
		preferAcronym:
			blob.prefer_abbreviation ?? DEFAULT_USER_SETTINGS.preferAcronym,
		quickAnalyzeWorkflow:
			blob.quick_analyze_workflow ?? DEFAULT_USER_SETTINGS.quickAnalyzeWorkflow,
		referenceExportFastaHeader: REFERENCE_EXPORT_FASTA_HEADERS.includes(
			blob.reference_export_fasta_header as ReferenceExportFastaHeader,
		)
			? (blob.reference_export_fasta_header as ReferenceExportFastaHeader)
			: DEFAULT_USER_SETTINGS.referenceExportFastaHeader,
		referenceExportTableFormat: REFERENCE_EXPORT_TABLE_FORMATS.includes(
			blob.reference_export_table_format as ReferenceExportTableFormat,
		)
			? (blob.reference_export_table_format as ReferenceExportTableFormat)
			: DEFAULT_USER_SETTINGS.referenceExportTableFormat,
		showIds: blob.show_ids ?? DEFAULT_USER_SETTINGS.showIds,
		showVersions: blob.show_versions ?? DEFAULT_USER_SETTINGS.showVersions,
		skipQuickAnalyzeDialog:
			blob.skip_quick_analyze_dialog ??
			DEFAULT_USER_SETTINGS.skipQuickAnalyzeDialog,
		timeFormat: TIME_FORMATS.includes(blob.time_format as TimeFormat)
			? (blob.time_format as TimeFormat)
			: DEFAULT_USER_SETTINGS.timeFormat,
		avatarSource: AVATAR_SOURCES.includes(blob.avatar_source as AvatarSource)
			? (blob.avatar_source as AvatarSource)
			: DEFAULT_USER_SETTINGS.avatarSource,
	};
}

/** Map the camelCase model to the shape written to the `settings` column. */
function toStoredAccountSettings(
	settings: AccountSettings,
): StoredAccountSettings {
	return {
		pathoscope_columns: settings.pathoscopeColumns,
		prefer_abbreviation: settings.preferAcronym,
		quick_analyze_workflow: settings.quickAnalyzeWorkflow,
		reference_export_fasta_header: settings.referenceExportFastaHeader,
		reference_export_table_format: settings.referenceExportTableFormat,
		show_ids: settings.showIds,
		show_versions: settings.showVersions,
		skip_quick_analyze_dialog: settings.skipQuickAnalyzeDialog,
		time_format: settings.timeFormat,
		avatar_source: settings.avatarSource,
	};
}

/** Filters accepted when searching users. */
export type FindUsersFilters = {
	term?: string;
	page?: number;
	perPage?: number;
	administrator?: boolean;
	active?: boolean;
	/** User ids to leave out of the results and counts. */
	excludeIds?: readonly number[];
};

/** Values accepted when creating a user. */
export type CreateUserValues = {
	username: string;
	password: string;
	email?: string;
	emailVerified?: boolean;
	administratorRole?: AdministratorRoleName | null;
	/** The start of the user's changelog watermark. */
	lastSeenChangelogAt: Date;
};

/** Values accepted when creating a pending user. */
export type CreatePendingUserValues = {
	email: string;
	administratorRole?: AdministratorRoleName | null;
	groups?: number[];
	primaryGroup?: number | null;
	/** The start of the user's changelog watermark. */
	lastSeenChangelogAt: Date;
};

/** Partial values accepted when updating a user. */
export type UserUpdateValues = {
	active?: boolean;
	username?: string;
	groups?: number[];
	primaryGroup?: number | null;
};

/** Inputs to change the signed-in user's own password. */
export type ChangePasswordValues = {
	userId: number;
	oldPassword: string;
	password: string;
};

/** Thrown when a requested user does not exist. */
export class UserNotFoundError extends AppError {}

/** Thrown when a supplied password does not match the user's stored one. */
export class InvalidPasswordError extends AppError {}

/** Thrown when a username conflicts with an existing user. */
export class UserConflictError extends AppError {}

/**
 * Thrown when a service account would get a username that API key
 * authentication refuses, which would leave it no way to authenticate.
 */
export class ServiceUsernameError extends AppError {}

/** Throw {@link ServiceUsernameError} if a service can't use `username`. */
export function assertServiceUsername(username: string): void {
	if (isJobUsername(username)) {
		throw new ServiceUsernameError();
	}
}

/** Thrown when a user's group assignment names an invalid group. */
export class GroupMembershipError extends AppError {}

function mapUnknownGroup(error: unknown): never {
	if (isForeignKeyViolation(error, ["user_groups_group_id_fkey"])) {
		throw new GroupMembershipError();
	}
	throw error;
}

/**
 * Thrown when an operation that assumes a usable account is aimed at one that
 * has not completed setup.
 */
export class PendingAccountError extends AppError {}

/** Thrown when first-instance creation runs after any user already exists. */
export class FirstAdministratorExistsError extends AppError {}

// The settings every newly created account starts with, and the fallback for
// any key a stored blob is missing.
const DEFAULT_USER_SETTINGS: AccountSettings = {
	pathoscopeColumns: [...PATHOSCOPE_COLUMNS],
	preferAcronym: false,
	skipQuickAnalyzeDialog: true,
	showIds: true,
	showVersions: true,
	quickAnalyzeWorkflow: "pathoscope",
	referenceExportFastaHeader: "full",
	referenceExportTableFormat: "csv",
	timeFormat: "relative",
	avatarSource: "initials",
};

// Every member of the administrator-role enum, with its capitalized name and
// description.
/** Merge the permissions granted by membership in a list of groups. */
function mergePermissions(memberships: Permissions[]): Permissions {
	const merged = emptyPermissions();
	for (const key of PERMISSION_NAMES) {
		for (const permissions of memberships) {
			if (permissions[key]) {
				merged[key] = true;
				break;
			}
		}
	}
	return merged;
}

type GroupMembershipRow = {
	userId: number;
	primary: boolean;
	id: number;
	legacyId: string | null;
	name: string;
	permissions: Permissions;
};

async function fetchGroupMemberships(
	db: Db,
	userIds: number[],
): Promise<GroupMembershipRow[]> {
	if (userIds.length === 0) {
		return [];
	}

	return db
		.select({
			userId: userGroupsTable.userId,
			primary: userGroupsTable.primary,
			id: groupsTable.id,
			legacyId: groupsTable.legacyId,
			name: groupsTable.name,
			permissions: groupsTable.permissions,
		})
		.from(userGroupsTable)
		.innerJoin(groupsTable, eq(groupsTable.id, userGroupsTable.groupId))
		.where(inArray(userGroupsTable.userId, userIds))
		.orderBy(asc(groupsTable.name));
}

function buildUser(row: UserRow, memberships: GroupMembershipRow[]): User {
	const groups = memberships.map((membership) => ({
		id: membership.id,
		legacyId: membership.legacyId,
		name: membership.name,
	}));
	const primary = memberships.find((membership) => membership.primary);

	return {
		...getUserIdentity(row),
		administratorRole: row.administratorRole,
		active: row.active,
		groups,
		lastPasswordChange: row.lastPasswordChange,
		permissions: mergePermissions(
			memberships.map((membership) => membership.permissions),
		),
		primaryGroup: primary
			? { id: primary.id, legacyId: primary.legacyId, name: primary.name }
			: null,
	};
}

/** Build users from rows, in order, with their groups and permissions. */
export async function assembleUsers(db: Db, rows: UserRow[]): Promise<User[]> {
	const memberships = await fetchGroupMemberships(
		db,
		rows.map((row) => row.id),
	);

	const byUser = new Map<number, GroupMembershipRow[]>();
	for (const membership of memberships) {
		const list = byUser.get(membership.userId) ?? [];
		list.push(membership);
		byUser.set(membership.userId, list);
	}

	return rows.map((row) => buildUser(row, byUser.get(row.id) ?? []));
}

/** List the administrator roles a user may be assigned. */
export function listAdministratorRoles(): AdministratorRole[] {
	return ADMINISTRATOR_ROLES;
}

/**
 * Count human users. Used to detect the first-user setup bootstrap.
 *
 * Every database is seeded with non-human principals, so a fresh instance
 * still has user rows.
 */
export async function getUserCount(db: Db): Promise<number> {
	const [row] = await db
		.select({ value: count() })
		.from(usersTable)
		.where(eq(usersTable.kind, "human"));
	return row?.value ?? 0;
}

/**
 * List every usable user, for populating owner filters.
 *
 * Pending accounts are left out, because they own nothing yet. Service
 * accounts stay in, because they can own samples and jobs.
 */
export async function listUsers(db: Db): Promise<UserNested[]> {
	return db
		.select({
			id: usersTable.id,
			username: selectSetUpUsername(usersTable.username),
			kind: usersTable.kind,
		})
		.from(usersTable)
		.where(
			and(
				eq(usersTable.active, true),
				eq(usersTable.lifecycleState, "normal"),
				grantablePrincipalFilter(),
			),
		)
		.orderBy(asc(usersTable.username));
}

/** Narrow a user to one that has completed setup. */
export function isSetUpUser(user: User): user is SetUpUser {
	return user.lifecycleState === "normal";
}

/**
 * Search set-up human users by username.
 *
 * Pending accounts and non-human principals are never returned. The user administration list reads
 * them through {@link findAdministeredUsers} instead.
 */
export async function findUsers(
	db: Db,
	filters: FindUsersFilters,
): Promise<UserSearchResult> {
	const {
		term = "",
		page = 1,
		perPage = 25,
		administrator,
		active = true,
		excludeIds = [],
	} = filters;

	const conditions = [
		humanPrincipalFilter(),
		eq(usersTable.active, active),
		eq(usersTable.lifecycleState, "normal"),
	];
	if (administrator === true) {
		conditions.push(isNotNull(usersTable.administratorRole));
	}
	if (administrator === false) {
		conditions.push(isNull(usersTable.administratorRole));
	}
	if (term) {
		conditions.push(ilike(usersTable.username, toSearchPattern(term)));
	}
	if (excludeIds.length) {
		conditions.push(notInArray(usersTable.id, [...excludeIds]));
	}
	const filter = and(...conditions);

	const [[totalRow], [foundRow], rows] = await Promise.all([
		db
			.select({ value: count() })
			.from(usersTable)
			.where(humanPrincipalFilter()),
		db.select({ value: count() }).from(usersTable).where(filter),
		db
			.select()
			.from(usersTable)
			.where(filter)
			.orderBy(asc(usersTable.username))
			.limit(perPage)
			.offset(getPageOffset(page, perPage)),
	]);

	const foundCount = foundRow?.value ?? 0;

	return {
		items: (await assembleUsers(db, rows)).filter(isSetUpUser),
		foundCount,
		totalCount: totalRow?.value ?? 0,
		page,
		pageCount: getPageCount(foundCount, perPage),
		perPage,
	};
}

/** Filters and ordering accepted by the user administration list. */
export type FindAdministeredUsersOptions = {
	term?: string;
	page?: number;
	perPage?: number;
	/** The account states to return. Empty returns every state. */
	statuses?: UserStatus[];
	/** The roles to return, where `"none"` means no administrator role. Empty returns every role. */
	roles?: UserRoleFilter[];
	sort?: UserSortField;
	direction?: SortDirection;
};

function getStatusCondition(status: UserStatus): SQL | undefined {
	if (status === "deactivated") {
		return eq(usersTable.active, false);
	}

	return and(
		eq(usersTable.active, true),
		eq(usersTable.lifecycleState, status === "invited" ? "pending" : "normal"),
	);
}

function getRoleCondition(roles: UserRoleFilter[]): SQL | undefined {
	const named = roles.filter((role) => role !== "none");

	return or(
		named.length ? inArray(usersTable.administratorRole, named) : undefined,
		roles.includes("none") ? isNull(usersTable.administratorRole) : undefined,
	);
}

function getSortExpressions(sort: UserSortField, direction: SortDirection) {
	const order = direction === "ascending" ? asc : desc;
	switch (sort) {
		case "email":
			// Accounts without an address go last in either direction.
			return [
				asc(sql`${usersTable.email} = ''`),
				order(sql`lower(${usersTable.email})`),
			];
		case "role":
			return [
				order(sql`case ${usersTable.administratorRole}
					when 'full' then 0
					when 'settings' then 1
					when 'users' then 2
					when 'base' then 3
					else 4 end`),
			];
		case "status":
			return [
				order(sql`case
					when not ${usersTable.active} then 2
					when ${usersTable.lifecycleState} = 'pending' then 1
					else 0 end`),
			];
		default:
			// Pending accounts have no username yet, so they go last in either
			// direction.
			return [
				asc(sql`${usersTable.username} is null`),
				order(usersTable.username),
			];
	}
}

/**
 * Find human users for the user administration list, with their email
 * addresses.
 *
 * Unlike {@link findUsers}, this returns pending and deactivated accounts, so
 * only administrators may call it.
 */
export async function findAdministeredUsers(
	db: Db,
	options: FindAdministeredUsersOptions,
): Promise<AdministeredUserSearchResult> {
	const {
		term = "",
		page = 1,
		perPage = 25,
		statuses = [],
		roles = [],
		sort = "username",
		direction = "ascending",
	} = options;

	const filter = and(
		humanPrincipalFilter(),
		term
			? or(
					ilike(usersTable.username, toSearchPattern(term)),
					ilike(usersTable.email, toSearchPattern(term)),
				)
			: undefined,
		statuses.length ? or(...statuses.map(getStatusCondition)) : undefined,
		roles.length ? getRoleCondition(roles) : undefined,
	);
	const [[totalRow], [foundRow], rows] = await Promise.all([
		db
			.select({ value: count() })
			.from(usersTable)
			.where(humanPrincipalFilter()),
		db.select({ value: count() }).from(usersTable).where(filter),
		db
			.select()
			.from(usersTable)
			.where(filter)
			.orderBy(
				...getSortExpressions(sort, direction),
				...getSortExpressions("username", "ascending"),
				asc(usersTable.id),
			)
			.limit(perPage)
			.offset(getPageOffset(page, perPage)),
	]);

	const foundCount = foundRow?.value ?? 0;
	const users = await assembleUsers(db, rows);

	return {
		items: users.map((user, index) => ({
			...user,
			email: rows[index]?.email ?? "",
		})),
		foundCount,
		totalCount: totalRow?.value ?? 0,
		page,
		pageCount: getPageCount(foundCount, perPage),
		perPage,
	};
}

/**
 * Read a human user for the administrator detail view, with their TOTP state.
 * Throws {@link UserNotFoundError} for a non-human principal.
 */
export async function getUser(
	db: Db,
	userId: number,
): Promise<AdministeredUserDetail> {
	const [row] = await db
		.select()
		.from(usersTable)
		.where(and(eq(usersTable.id, userId), humanPrincipalFilter()))
		.limit(1);

	if (!row) {
		throw new UserNotFoundError();
	}

	const user = takeFirstOrThrow(await assembleUsers(db, [row]));

	return { ...user, twoFactorEnabled: row.twoFactorEnabled ?? false };
}

/** Get the username of the user with `userId`, or `null` when they have none. */
export async function getUsername(
	db: Db,
	userId: number,
): Promise<string | null> {
	const [row] = await db
		.select({ username: usersTable.username })
		.from(usersTable)
		.where(eq(usersTable.id, userId))
		.limit(1);

	return row?.username ?? null;
}

/**
 * Get the email whose Gravatar represents the user with `username`, or `null`
 * when the user has none to show.
 *
 * Only an active user who chose Gravatar has one.
 */
export async function getGravatarEmail(
	db: Db,
	username: string,
): Promise<string | null> {
	const [row] = await db
		.select({
			active: usersTable.active,
			email: usersTable.email,
			settings: usersTable.settings,
		})
		.from(usersTable)
		.where(eq(usersTable.username, normalizeUsername(username)))
		.limit(1);

	if (
		!row?.active ||
		fromStoredAccountSettings(row.settings).avatarSource !== "gravatar"
	) {
		return null;
	}

	return normalizeEmail(row.email) || null;
}

/** Read the signed-in user's own account, including their email and settings. */
export async function getAccount(db: Db, userId: number): Promise<Account> {
	const [row] = await db
		.select()
		.from(usersTable)
		.where(eq(usersTable.id, userId))
		.limit(1);

	if (!row) {
		throw new UserNotFoundError();
	}

	const user = takeFirstOrThrow(await assembleUsers(db, [row]));

	// Only a set-up human can sign in. A pending account or a non-human
	// principal, which has no password change date, has no account view.
	if (user.lifecycleState === "pending" || user.lastPasswordChange === null) {
		throw new UserNotFoundError();
	}

	return {
		...user,
		lastPasswordChange: user.lastPasswordChange,
		email: row.email,
		lastSeenChangelogAt: row.lastSeenChangelogAt,
		settings: fromStoredAccountSettings(row.settings),
	};
}

/**
 * Advance the user's changelog watermark to the date of the newest entry they
 * have seen.
 *
 * The watermark starts at the date the caller gives when it creates the user,
 * or at the time the column was added, which can be later than an entry's
 * date. The write only moves it
 * forward, so marking an older entry as seen can't bring back entries the user
 * never had as unread.
 */
export async function markChangelogSeen(
	db: Db,
	userId: number,
	newestEntryDate: Date,
): Promise<void> {
	await db
		.update(usersTable)
		.set({ lastSeenChangelogAt: newestEntryDate })
		.where(
			and(
				eq(usersTable.id, userId),
				lt(usersTable.lastSeenChangelogAt, newestEntryDate),
			),
		);
}

/**
 * Read the signed-in user's email verification and TOTP state.
 *
 * The recovery-code count is not here. Better Auth holds the codes encrypted,
 * so the caller counts them through Better Auth.
 */
export async function getAccountSecurity(
	db: Db,
	userId: number,
): Promise<Omit<AccountSecurity, "recoveryCodesRemaining">> {
	const [[row], [pending], [policy]] = await Promise.all([
		db
			.select({
				email: usersTable.email,
				emailVerified: usersTable.emailVerified,
				twoFactorEnabled: usersTable.twoFactorEnabled,
			})
			.from(usersTable)
			.where(eq(usersTable.id, userId))
			.limit(1),
		db
			.select({ candidateEmail: setupTokens.candidateEmail })
			.from(setupTokens)
			.where(
				and(
					eq(setupTokens.userId, userId),
					eq(setupTokens.purpose, "email_verification"),
					isNull(setupTokens.consumedAt),
					isNull(setupTokens.supersededAt),
					sql`${setupTokens.expiresAt} > timezone('utc', clock_timestamp())`,
				),
			)
			.limit(1),
		db
			.select({ mfaPolicy: settingsTable.mfaPolicy })
			.from(settingsTable)
			.where(eq(settingsTable.id, 1))
			.limit(1),
	]);

	if (!row) {
		throw new UserNotFoundError();
	}

	// A token for the current address verifies it and changes nothing.
	const candidateEmail = pending?.candidateEmail ?? null;
	const pendingEmail =
		candidateEmail && candidateEmail !== normalizeEmail(row.email)
			? candidateEmail
			: null;

	return {
		emailVerified: row.emailVerified,
		mfaRequired: policy?.mfaPolicy === "required",
		pendingEmail,
		twoFactorEnabled: row.twoFactorEnabled ?? false,
	};
}

const STORED_ACCOUNT_SETTINGS_KEYS: {
	[K in keyof AccountSettings]: keyof StoredAccountSettings;
} = {
	pathoscopeColumns: "pathoscope_columns",
	preferAcronym: "prefer_abbreviation",
	quickAnalyzeWorkflow: "quick_analyze_workflow",
	referenceExportFastaHeader: "reference_export_fasta_header",
	referenceExportTableFormat: "reference_export_table_format",
	showIds: "show_ids",
	showVersions: "show_versions",
	skipQuickAnalyzeDialog: "skip_quick_analyze_dialog",
	timeFormat: "time_format",
	avatarSource: "avatar_source",
};

/**
 * Merge a partial change into the signed-in user's own settings and return
 * the settings that result.
 *
 * The merge happens in one statement, so two changes to different keys made
 * at the same time cannot overwrite each other.
 */
export async function updateAccountSettings(
	db: Db,
	userId: number,
	settings: Partial<AccountSettings>,
): Promise<AccountSettings> {
	const patch = Object.fromEntries(
		Object.entries(settings)
			.filter(([, value]) => value !== undefined)
			.map(([key, value]) => [
				STORED_ACCOUNT_SETTINGS_KEYS[key as keyof AccountSettings],
				value,
			]),
	);

	const [row] = await db
		.update(usersTable)
		.set({
			settings: sql`${usersTable.settings} || ${JSON.stringify(patch)}::jsonb`,
		})
		.where(eq(usersTable.id, userId))
		.returning({ settings: usersTable.settings });

	if (!row) {
		throw new UserNotFoundError();
	}

	await emit("account", userId, "update");

	return fromStoredAccountSettings(row.settings);
}

/**
 * Change the signed-in user's own password, after verifying the one they
 * already hold.
 *
 * The change revokes every Better Auth session in the same transaction. The
 * web boundary signs the caller in again after commit;
 * session cookies remain transport state and never enter the data layer.
 */
export async function changePassword(
	db: Db,
	{ userId, oldPassword, password }: ChangePasswordValues,
): Promise<Account> {
	const [existing] = await db
		.select({ password: usersTable.password })
		.from(usersTable)
		.where(eq(usersTable.id, userId))
		.limit(1);

	if (!existing) {
		throw new UserNotFoundError();
	}

	// A pending account has no password to verify against and no session to
	// have reached this from. Reported as a bad credential rather than as a
	// lifecycle state, which is all the caller of a password form needs.
	if (existing.password === null) {
		throw new InvalidPasswordError();
	}

	const currentPassword = existing.password;

	if (!(await verifyPassword(oldPassword, currentPassword))) {
		throw new InvalidPasswordError();
	}

	// Hashing is CPU-bound and slow by design, so it happens before the
	// transaction opens rather than holding one idle for the duration.
	const hashed = await hashPassword(password);

	// One unit: a failure partway through must not leave the password changed
	// with no session to show for it. The order matters — update the user, revoke
	// the old sessions, then create the replacement, which has to come last or
	// the revocation would take it with the rest.
	//
	// Matching the verified hash prevents this write from replacing a newer
	// credential when another password change wins the race.
	await db.transaction(async (tx) => {
		await lockUserSetupCredentials(tx, userId);
		const updated = await tx
			.update(usersTable)
			.set({
				password: hashed,
				passwordChangeRequired: false,
				lastPasswordChange: new Date(),
			})
			.where(
				and(
					eq(usersTable.id, userId),
					eq(usersTable.password, currentPassword),
				),
			)
			.returning({ id: usersTable.id });

		if (updated.length === 0) {
			throw new InvalidPasswordError();
		}

		await updateAuthPassword(tx, userId, hashed);
		await tx.delete(authSessions).where(eq(authSessions.userId, userId));
		await supersedeSetupTokens(tx, userId, "password_recovery");
		await supersedeSetupTokens(tx, userId, "administrator_recovery");
		await queuePasswordChangedEmail(tx, userId);
	});

	// An administrator with this user's detail open sees last_password_change,
	// so publish the update.
	await emit("users", userId, "update");

	return getAccount(db, userId);
}

/** Read a user's administrator role without assembling the full user. */
export async function getAdministratorRole(
	db: Db,
	userId: number,
): Promise<AdministratorRoleName | null> {
	const [row] = await db
		.select({ administratorRole: usersTable.administratorRole })
		.from(usersTable)
		.where(eq(usersTable.id, userId))
		.limit(1);

	return row?.administratorRole ?? null;
}

/**
 * Add a new user to its groups.
 *
 * Throws {@link GroupMembershipError} for an unknown group, or for a primary
 * group that is not one of `groups`.
 */
export async function insertGroupMemberships(
	tx: DbOrTx,
	userId: number,
	{
		groups = [],
		primaryGroup = null,
	}: { groups?: number[]; primaryGroup?: number | null },
): Promise<void> {
	const groupIds = Array.from(new Set(groups));

	if (primaryGroup !== null && !groupIds.includes(primaryGroup)) {
		throw new GroupMembershipError();
	}

	if (groupIds.length > 0) {
		await tx
			.insert(userGroupsTable)
			.values(
				groupIds.map((groupId) => ({
					userId,
					groupId,
					primary: groupId === primaryGroup,
				})),
			)
			.catch(mapUnknownGroup);
	}
}

/**
 * Create an account that exists but cannot yet be signed in as.
 *
 * The administrator role and group memberships are set here. The username
 * stays null so the invitee can choose it during acceptance.
 * The credential is also missing: `password` stays null and `lifecycle_state` is `pending`,
 * which the `pending_has_no_password` constraint holds together. The Better Auth
 * credential row exists with a null password, so acceptance fills the credential
 * and never creates a second identity.
 *
 * No password is generated and none is transmitted. Completing the account is
 * `completeAccountSetup`'s job, authorized by a setup token.
 *
 * `active` is left at its default of true. Activation is the administrator's
 * separate switch, and a pending account is already unusable — conflating the
 * two would make deactivating an invited user indistinguishable from never
 * having invited them.
 */
export async function createPendingUserInTransaction(
	tx: DbOrTx,
	values: CreatePendingUserValues,
): Promise<number> {
	const email = normalizeEmail(values.email);
	const now = new Date();
	await claimEmail(tx, 0, email);
	const row = takeFirstOrThrow(
		await tx
			.insert(usersTable)
			.values({
				authMigratedAt: now,
				email,
				lifecycleState: "pending",
				administratorRole: values.administratorRole ?? null,
				lastPasswordChange: now,
				lastSeenChangelogAt: values.lastSeenChangelogAt,
				legacyId: null,
				settings: toStoredAccountSettings(DEFAULT_USER_SETTINGS),
			})
			.returning({ id: usersTable.id }),
	);

	await tx.insert(authAccounts).values({
		accountId: String(row.id),
		providerId: CREDENTIAL_PROVIDER_ID,
		userId: row.id,
		password: null,
		createdAt: now,
		updatedAt: now,
	});

	await insertGroupMemberships(tx, row.id, values);

	return row.id;
}

export async function createUser(
	db: Db,
	values: CreateUserValues,
): Promise<User> {
	const password = await hashPassword(values.password);

	try {
		const userId = await db.transaction((tx) =>
			createUserInTransaction(tx, values, password),
		);

		await emit("users", userId, "create");

		return getUser(db, userId);
	} catch (error) {
		if (isUniqueViolation(error)) {
			throw new UserConflictError();
		}
		throw error;
	}
}

/** Insert a normal user and Better Auth credential in the caller's transaction. */
export async function createUserInTransaction(
	tx: DbOrTx,
	values: CreateUserValues,
	password: Buffer,
): Promise<number> {
	const now = new Date();
	const email = values.email ? normalizeEmail(values.email) : "";
	if (email) {
		await claimEmail(tx, 0, email);
	}
	const row = takeFirstOrThrow(
		await tx
			.insert(usersTable)
			.values({
				authMigratedAt: now,
				username: normalizeUsername(values.username),
				email,
				emailVerified: values.emailVerified ?? false,
				password,
				administratorRole: values.administratorRole ?? null,
				lastPasswordChange: now,
				lastSeenChangelogAt: values.lastSeenChangelogAt,
				legacyId: null,
				settings: toStoredAccountSettings(DEFAULT_USER_SETTINGS),
			})
			.returning({ id: usersTable.id }),
	);

	await tx.insert(authAccounts).values({
		accountId: String(row.id),
		providerId: CREDENTIAL_PROVIDER_ID,
		userId: row.id,
		password: password.toString("utf8"),
		createdAt: now,
		updatedAt: now,
	});

	return row.id;
}

/** Inputs for transactionally creating the first instance administrator. */
export type CreateFirstAdministratorInput = {
	username: string;
	email: string;
	password: string;
	deliveryAvailable: boolean;
	getVerificationUrl: (token: string) => string;
	keyring: Keyring;
	/** The start of the administrator's changelog watermark. */
	lastSeenChangelogAt: Date;
};

/** Create exactly one first administrator and optional verification message. */
export async function createFirstAdministrator(
	db: Db,
	input: CreateFirstAdministratorInput,
): Promise<{ user: User; emailVerificationRequired: boolean }> {
	// The endpoint is unauthenticated, so refuse before the costly hash. The
	// locked count below still decides concurrent attempts.
	const [anyUser] = await db
		.select({ id: usersTable.id })
		.from(usersTable)
		.where(eq(usersTable.kind, "human"))
		.limit(1);
	if (anyUser) {
		throw new FirstAdministratorExistsError();
	}

	const password = await hashPassword(input.password);
	const result = await db.transaction(async (tx) => {
		await tx.execute(
			sql`select pg_advisory_xact_lock(hashtext('first_instance_bootstrap'))`,
		);
		const [existing] = await tx
			.select({ value: count() })
			.from(usersTable)
			.where(eq(usersTable.kind, "human"));
		if ((existing?.value ?? 0) > 0) {
			throw new FirstAdministratorExistsError();
		}

		const userId = await createUserInTransaction(
			tx,
			{
				username: input.username,
				email: input.email,
				password: input.password,
				administratorRole: "full",
				emailVerified: false,
				lastSeenChangelogAt: input.lastSeenChangelogAt,
			},
			password,
		);

		let emailVerificationRequired = false;
		if (input.deliveryAvailable) {
			const verification = await queueEmailVerificationInTransaction(tx, {
				userId,
				candidateEmail: normalizeEmail(input.email),
				sourceEmail: normalizeEmail(input.email),
				username: normalizeUsername(input.username),
				getVerificationUrl: input.getVerificationUrl,
				keyring: input.keyring,
			});
			emailVerificationRequired = verification.queued;
		}
		return { userId, emailVerificationRequired };
	});

	await emit("users", result.userId, "create");
	return {
		user: await getUser(db, result.userId),
		emailVerificationRequired: result.emailVerificationRequired,
	};
}

/** Update a human user. Throws {@link UserNotFoundError} for any other kind. */
export async function updateUser(
	db: Db,
	userId: number,
	values: UserUpdateValues,
): Promise<User> {
	await updatePrincipal(db, userId, "human", values);

	return getUser(db, userId);
}

/**
 * Update a user row that holds a principal of `kind`.
 *
 * Throws {@link UserNotFoundError} if `userId` is a principal of another kind.
 */
export async function updatePrincipal(
	db: Db,
	userId: number,
	kind: "human" | "service",
	values: UserUpdateValues,
): Promise<void> {
	if (kind === "service" && values.username !== undefined) {
		assertServiceUsername(values.username);
	}

	const [existing] = await db
		.select({
			id: usersTable.id,
			lifecycleState: usersTable.lifecycleState,
		})
		.from(usersTable)
		.where(and(eq(usersTable.id, userId), eq(usersTable.kind, kind)))
		.limit(1);

	if (!existing) {
		throw new UserNotFoundError();
	}

	if (values.username !== undefined && existing.lifecycleState === "pending") {
		throw new PendingAccountError();
	}

	const patch: Partial<typeof usersTable.$inferInsert> = {};
	if (values.active !== undefined) {
		patch.active = values.active;
	}
	if (values.username !== undefined) {
		patch.username = normalizeUsername(values.username);
	}
	const revokeSessions = values.active !== undefined;

	await db.transaction(async (tx) => {
		if (values.active === false) {
			await lockUserSetupCredentials(tx, userId);
			await assertFullAdministratorRemains(tx, userId);
		}
		if (Object.keys(patch).length > 0) {
			try {
				await tx.update(usersTable).set(patch).where(eq(usersTable.id, userId));
			} catch (error) {
				if (isUniqueViolation(error)) {
					throw new UserConflictError();
				}
				throw error;
			}
		}

		if (revokeSessions) {
			await tx.delete(authSessions).where(eq(authSessions.userId, userId));
		}

		if (values.active === false) {
			await invalidateUserSetupTokens(tx, userId);
			await invalidateUserSetupSessions(tx, userId);
		}

		if (values.groups !== undefined) {
			// Re-applied to the new membership rows so toggling group membership
			// without also sending primaryGroup doesn't silently clear it.
			const currentPrimary = await tx
				.select({ groupId: userGroupsTable.groupId })
				.from(userGroupsTable)
				.where(
					and(
						eq(userGroupsTable.userId, userId),
						eq(userGroupsTable.primary, true),
					),
				)
				.limit(1)
				.then((rows) => rows[0]?.groupId);

			await tx
				.delete(userGroupsTable)
				.where(eq(userGroupsTable.userId, userId));

			const uniqueGroupIds = Array.from(new Set(values.groups));
			if (uniqueGroupIds.length > 0) {
				await tx
					.insert(userGroupsTable)
					.values(
						uniqueGroupIds.map((groupId) => ({
							userId,
							groupId,
							primary: groupId === currentPrimary,
						})),
					)
					.catch(mapUnknownGroup);
			}
		}

		if (values.primaryGroup === null) {
			await tx
				.update(userGroupsTable)
				.set({ primary: false })
				.where(eq(userGroupsTable.userId, userId));
		} else if (values.primaryGroup !== undefined) {
			await tx
				.update(userGroupsTable)
				.set({ primary: false })
				.where(eq(userGroupsTable.userId, userId));

			const promoted = await tx
				.update(userGroupsTable)
				.set({ primary: true })
				.where(
					and(
						eq(userGroupsTable.userId, userId),
						eq(userGroupsTable.groupId, values.primaryGroup),
					),
				)
				.returning({ groupId: userGroupsTable.groupId });

			if (promoted.length === 0) {
				throw new GroupMembershipError();
			}
		}
	});

	await emit("users", userId, "update");
}

export async function setAdministratorRole(
	db: Db,
	userId: number,
	role: AdministratorRoleName | null,
): Promise<User> {
	await db.transaction(async (tx) => {
		await lockUserSetupCredentials(tx, userId);
		if (role !== "full") {
			await assertFullAdministratorRemains(tx, userId);
		}
		const [row] = await tx
			.update(usersTable)
			.set({ administratorRole: role })
			.where(and(eq(usersTable.id, userId), humanPrincipalFilter()))
			.returning({ id: usersTable.id });
		if (!row) {
			throw new UserNotFoundError();
		}
		await supersedeSetupTokens(tx, userId, "administrator_recovery");
	});

	await emit("users", userId, "update");

	return getUser(db, userId);
}
