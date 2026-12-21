import { describe, expect, it } from "vitest";
import { checkNewPassword } from "./passwordCheck";
import { CommonPasswordError, PasswordTooShortError } from "./passwordPolicy";

describe("checkNewPassword", () => {
	it("refuses a common password", () => {
		expect(() => checkNewPassword("password123", 8)).toThrow(
			new CommonPasswordError(),
		);
	});

	it("refuses a common password in a different case", () => {
		expect(() => checkNewPassword("PassWord123", 8)).toThrow(
			CommonPasswordError,
		);
	});

	it("refuses a short password before checking the list", () => {
		expect(() => checkNewPassword("password123", 15)).toThrow(
			PasswordTooShortError,
		);
	});

	it.each([
		"correct horse battery staple",
		"ünïcödé-pässwörd-wïth-äccents",
		"a".repeat(64),
	])("accepts %s", (password) => {
		expect(() => checkNewPassword(password, 15)).not.toThrow();
	});
});
