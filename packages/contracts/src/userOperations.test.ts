import { describe, expect, it } from "vitest";
import { getUserOperationRefusal } from "./userOperations";

const full = { id: 1, administratorRole: "full" } as const;
const usersAdministrator = { id: 2, administratorRole: "users" } as const;
const member = { id: 3, administratorRole: null };

describe("getUserOperationRefusal", () => {
	it.each([
		["access_revoke", "Cannot revoke own access"],
		["deactivate", "Cannot deactivate own account"],
		["role_set", "Cannot change own role"],
		["service_account_convert", "Cannot convert own account"],
		["totp_reset", "Cannot reset own two-factor authentication"],
	] as const)(
		"refuses %s on the caller's own account",
		(operation, message) => {
			expect(getUserOperationRefusal(full, full, operation)).toEqual({
				reason: "own_account",
				message,
			});
		},
	);

	it.each(["update", "recovery_link_manage"] as const)(
		"allows %s on the caller's own account",
		(operation) => {
			expect(getUserOperationRefusal(full, full, operation)).toBeNull();
		},
	);

	it.each(["full", "settings", "users", "base"] as const)(
		"needs the full role to act on a %s administrator",
		(administratorRole) => {
			const target = { id: 4, administratorRole };

			expect(getUserOperationRefusal(full, target, "deactivate")).toBeNull();
			expect(
				getUserOperationRefusal(usersAdministrator, target, "deactivate"),
			).toEqual({ reason: "insufficient_role" });
		},
	);

	it("allows acting on a user who is not an administrator", () => {
		expect(
			getUserOperationRefusal(usersAdministrator, member, "deactivate"),
		).toBeNull();
	});

	it("applies the role rule to a target with no account", () => {
		expect(
			getUserOperationRefusal(
				usersAdministrator,
				{ id: null, administratorRole: "base" },
				"invitation_manage",
			),
		).toEqual({ reason: "insufficient_role" });
	});
});
