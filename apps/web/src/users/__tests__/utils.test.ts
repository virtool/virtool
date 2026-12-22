import {
	canEditUser,
	canManageUser,
	canResetTotp,
	getGroupRemoval,
} from "@users/utils";
import type { Account } from "@virtool/contracts";
import { describe, expect, it } from "vitest";

const administrator = { administratorRole: "full" as const, id: 1 };

describe("canResetTotp()", () => {
	it.each<[string, Account["administratorRole"], number, boolean, boolean]>([
		["an enrolled user", "full", 2, true, true],
		["a user without two-factor authentication", "full", 2, false, false],
		["an administrator without the full role", "users", 2, true, false],
		["the administrator's own account", "full", 1, true, false],
	])("should decide for %s", (_, role, userId, twoFactorEnabled, expected) => {
		expect(
			canResetTotp(
				{ administratorRole: role, id: 1 },
				{ administratorRole: null, id: userId, twoFactorEnabled },
			),
		).toBe(expected);
	});

	it("should refuse while the account is unknown", () => {
		expect(
			canResetTotp(undefined, {
				administratorRole: null,
				id: 2,
				twoFactorEnabled: true,
			}),
		).toBe(false);
	});
});

describe("canManageUser()", () => {
	it.each([
		["another user", administrator, 2, true],
		["the administrator's own user", administrator, 1, false],
		["an unknown account", undefined, 2, false],
	])("should decide for %s", (_, account, id, expected) => {
		expect(
			canManageUser(account, { administratorRole: null, id }, "deactivate"),
		).toBe(expected);
	});
});

describe("canEditUser()", () => {
	it.each<
		[
			string,
			Account["administratorRole"],
			Account["administratorRole"],
			boolean,
		]
	>([
		["a users administrator and a member", "users", null, true],
		["a users administrator and an administrator", "users", "base", false],
		["a full administrator and an administrator", "full", "full", true],
		["a base administrator and a member", "base", null, false],
	])("should decide for %s", (_, role, targetRole, expected) => {
		expect(
			canEditUser(
				{ administratorRole: role, id: 1 },
				{ administratorRole: targetRole, id: 2 },
			),
		).toBe(expected);
	});
});

describe("getGroupRemoval()", () => {
	it("should clear the primary group when it is removed", () => {
		expect(getGroupRemoval([1, 2], 1, 1)).toEqual({
			groups: [2],
			clearsPrimary: true,
		});
	});

	it("should keep the primary group when another is removed", () => {
		expect(getGroupRemoval([1, 2], 1, 2)).toEqual({
			groups: [1],
			clearsPrimary: false,
		});
	});
});
