import { describe, expect, it } from "vitest";
import { getBrowserRestriction } from "./browserRestrictions";

describe("getBrowserRestriction", () => {
	it.each([
		[false, false, null],
		[false, true, "mfa_enrollment"],
		[true, false, "password_change"],
		[true, true, "password_change"],
	])(
		"with password change %s and MFA enrollment %s gives %s",
		(passwordChangeRequired, mfaEnrollmentRequired, expected) => {
			expect(
				getBrowserRestriction({
					mfaEnrollmentRequired,
					passwordChangeRequired,
				}),
			).toBe(expected);
		},
	);
});
