import {
	emptyPermissions,
	type Group,
	type GroupMinimal,
	type GroupSearchResult,
	type Permissions,
	type UserIdentity,
} from "@virtool/contracts";
import { and, asc, count, eq, ilike, notInArray, sql } from "drizzle-orm";
import { isUniqueViolation } from "../db/errors";
import { getPageCount, getPageOffset } from "../db/pagination";
import type { Db } from "../db/pg";
import { takeFirstOrThrow } from "../db/rows";
import {
	type GroupRow,
	groups as groupsTable,
	userGroups as userGroupsTable,
} from "../db/schema/groups";
import { users as usersTable } from "../db/schema/users";
import { toSearchPattern } from "../db/search";
import { AppError } from "../errors";
import { emit } from "../events/emit";
import { grantablePrincipalFilter } from "../users/principals";
import { getUserIdentity } from "../users/username";

/** Partial values accepted when updating a group. */
export type GroupUpdateValues = {
	name?: string;
	permissions?: Partial<Permissions>;
};

/** Thrown when a requested group does not exist. */
export class GroupNotFoundError extends AppError {}

/** Thrown when a group name conflicts with an existing group. */
export class GroupConflictError extends AppError {}

/** The columns that project a group row onto `GroupMinimal`. */
export const groupMinimalColumns = {
	id: groupsTable.id,
	legacyId: groupsTable.legacyId,
	name: groupsTable.name,
};

function toGroupMinimal(row: GroupRow): GroupMinimal {
	return {
		id: row.id,
		legacyId: row.legacyId,
		name: row.name,
	};
}

// An invitation assigns groups, so pending accounts are members too. They sort
// last because they have no username yet. `system` and `unknown` principals
// never count as members.
async function fetchGroupUsers(
	db: Db,
	groupId: number,
): Promise<UserIdentity[]> {
	const rows = await db
		.select({
			id: usersTable.id,
			lifecycleState: usersTable.lifecycleState,
			username: usersTable.username,
		})
		.from(usersTable)
		.innerJoin(userGroupsTable, eq(userGroupsTable.userId, usersTable.id))
		.where(
			and(eq(userGroupsTable.groupId, groupId), grantablePrincipalFilter()),
		)
		.orderBy(asc(usersTable.username), asc(usersTable.id));

	return rows.map(getUserIdentity);
}

export async function listGroups(db: Db): Promise<GroupMinimal[]> {
	const rows = await db
		.select()
		.from(groupsTable)
		.orderBy(asc(groupsTable.name));

	return rows.map(toGroupMinimal);
}

export async function findGroups(
	db: Db,
	term: string,
	page: number,
	perPage: number,
	excludeIds: readonly number[] = [],
): Promise<GroupSearchResult> {
	const filter = and(
		term ? ilike(groupsTable.name, toSearchPattern(term)) : undefined,
		excludeIds.length ? notInArray(groupsTable.id, [...excludeIds]) : undefined,
	);

	const [[foundRow], [totalRow], rows] = await Promise.all([
		db.select({ value: count() }).from(groupsTable).where(filter),
		db.select({ value: count() }).from(groupsTable),
		db
			.select()
			.from(groupsTable)
			.where(filter)
			.orderBy(asc(groupsTable.name))
			.limit(perPage)
			.offset(getPageOffset(page, perPage)),
	]);

	const foundCount = foundRow?.value ?? 0;

	return {
		items: rows.map(toGroupMinimal),
		foundCount,
		totalCount: totalRow?.value ?? 0,
		page,
		pageCount: getPageCount(foundCount, perPage),
		perPage,
	};
}

export async function getGroup(db: Db, groupId: number): Promise<Group> {
	const [row] = await db
		.select()
		.from(groupsTable)
		.where(eq(groupsTable.id, groupId));

	if (!row) {
		throw new GroupNotFoundError();
	}

	const users = await fetchGroupUsers(db, row.id);

	return {
		...toGroupMinimal(row),
		permissions: row.permissions,
		users,
	};
}

export async function createGroup(db: Db, name: string): Promise<Group> {
	try {
		const row = takeFirstOrThrow(
			await db
				.insert(groupsTable)
				.values({
					name,
					legacyId: null,
					permissions: emptyPermissions(),
				})
				.returning(),
		);

		await emit("groups", row.id, "create");

		return {
			...toGroupMinimal(row),
			permissions: row.permissions,
			users: [],
		};
	} catch (error) {
		if (isUniqueViolation(error)) {
			throw new GroupConflictError();
		}
		throw error;
	}
}

export async function updateGroup(
	db: Db,
	groupId: number,
	values: GroupUpdateValues,
): Promise<Group> {
	// Merge in Postgres so concurrent toggles on the same group can't overwrite
	// each other with a stale copy of the permissions.
	const patch = {
		...(values.name !== undefined && { name: values.name }),
		...(values.permissions !== undefined && {
			permissions: sql`${groupsTable.permissions} || ${JSON.stringify(values.permissions)}::jsonb`,
		}),
	};

	if (Object.keys(patch).length === 0) {
		return getGroup(db, groupId);
	}

	const [row] = await db
		.update(groupsTable)
		.set(patch)
		.where(eq(groupsTable.id, groupId))
		.returning({ id: groupsTable.id })
		.catch((error: unknown) => {
			if (isUniqueViolation(error)) {
				throw new GroupConflictError();
			}
			throw error;
		});

	if (!row) {
		throw new GroupNotFoundError();
	}

	await emit("groups", groupId, "update");

	return getGroup(db, groupId);
}

export async function deleteGroup(db: Db, groupId: number): Promise<void> {
	const [row] = await db
		.delete(groupsTable)
		.where(eq(groupsTable.id, groupId))
		.returning({ id: groupsTable.id });

	if (!row) {
		throw new GroupNotFoundError();
	}

	await emit("groups", row.id, "delete");
}
