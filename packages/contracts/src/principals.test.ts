import { describe, expect, it } from "vitest";
import { canAuthenticateWith, getAuthenticatingKinds } from "./principals";

describe("canAuthenticateWith", () => {
	it("lets a human sign in and use an API key", () => {
		expect(canAuthenticateWith("human", "sign_in")).toBe(true);
		expect(canAuthenticateWith("human", "api_key")).toBe(true);
	});

	it("lets a service use only an API key", () => {
		expect(canAuthenticateWith("service", "sign_in")).toBe(false);
		expect(canAuthenticateWith("service", "api_key")).toBe(true);
	});

	it.each(["system", "unknown"] as const)(
		"never lets %s authenticate",
		(kind) => {
			expect(canAuthenticateWith(kind, "sign_in")).toBe(false);
			expect(canAuthenticateWith(kind, "api_key")).toBe(false);
		},
	);
});

describe("getAuthenticatingKinds", () => {
	it("lists the kinds for each method", () => {
		expect(getAuthenticatingKinds("sign_in")).toEqual(["human"]);
		expect(getAuthenticatingKinds("api_key")).toEqual(["human", "service"]);
	});
});
