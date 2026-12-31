import { describe, expect, it } from "vitest";
import {
	bool,
	num,
	numberArray,
	numInRange,
	oneOfArray,
	parseSearch,
	rowIdOptional,
	str,
	stringArray,
	stringifySearch,
	strOptional,
} from "../searchParams";

const states = ["pending", "running", "succeeded"] as const;

describe("stringifySearch()", () => {
	it("should write arrays as repeated keys without JSON", () => {
		expect(
			stringifySearch({ page: 2, reads: true, state: ["pending", "running"] }),
		).toBe("?page=2&reads=true&state=pending&state=running");
	});

	it("should write strings without quotes", () => {
		expect(stringifySearch({ term: "2024", hit: "[1]" })).toBe(
			"?term=2024&hit=%5B1%5D",
		);
	});

	it("should write an empty array as an empty value", () => {
		expect(stringifySearch({ state: [] })).toBe("?state=");
	});

	it("should leave out undefined params", () => {
		expect(stringifySearch({ sort: undefined })).toBe("");
	});

	it("should throw on a nested object", () => {
		expect(() => stringifySearch({ filter: { a: 1 } })).toThrow(TypeError);
	});
});

describe("parseSearch()", () => {
	it("should give strings, and string arrays for repeated keys", () => {
		expect({
			...parseSearch("?page=2&state=pending&state=running"),
		}).toEqual({ page: "2", state: ["pending", "running"] });
	});
});

describe("round trip", () => {
	it.each([
		["one state", ["running"]],
		["two states", ["pending", "running"]],
		["no states", []],
	])("should keep %s", (_, state) => {
		const search = parseSearch(stringifySearch({ state }));

		expect(oneOfArray(search.state, states, ["pending"])).toEqual(state);
	});

	it("should keep a numeric search term a string", () => {
		const search = parseSearch(stringifySearch({ term: "123" }));

		expect(str(search.term, "")).toBe("123");
	});
});

describe("legacy JSON links", () => {
	it("should read JSON arrays", () => {
		const search = parseSearch(
			`?state=${encodeURIComponent('["pending","running"]')}&labels=${encodeURIComponent("[1,2]")}`,
		);

		expect(oneOfArray(search.state, states, [])).toEqual([
			"pending",
			"running",
		]);
		expect(numberArray(search.labels, [])).toEqual([1, 2]);
	});

	it("should unquote strings the JSON encoding quoted", () => {
		expect(str('"2024"', "")).toBe("2024");
		expect(strOptional('"true"')).toBe("true");
	});

	it("should keep quotes on other strings", () => {
		expect(str('"foo"', "")).toBe('"foo"');
	});
});

describe("coercion", () => {
	it("should coerce numbers", () => {
		expect(num("2", 1)).toBe(2);
		expect(num(2, 1)).toBe(2);
		expect(num("", 1)).toBe(1);
		expect(num("two", 1)).toBe(1);
		expect(numInRange("0.5", 0, 1, 0)).toBe(0.5);
		expect(numInRange("2", 0, 1, 0)).toBe(0);
	});

	it("should discard anything but a positive integer as a row id", () => {
		expect(rowIdOptional("5")).toBe(5);
		expect(rowIdOptional(5)).toBe(5);

		for (const value of ["0", "-1", "1.5", "abc", "", undefined]) {
			expect(rowIdOptional(value)).toBeUndefined();
		}
	});

	it("should coerce booleans", () => {
		expect(bool("true", false)).toBe(true);
		expect(bool("false", true)).toBe(false);
		expect(bool(true, false)).toBe(true);
		expect(bool("yes", false)).toBe(false);
	});

	it("should take a bare value as a one-item list", () => {
		expect(numberArray("3", [])).toEqual([3]);
		expect(stringArray("pathoscope", [])).toEqual(["pathoscope"]);
		expect(oneOfArray("running", states, [])).toEqual(["running"]);
	});

	it("should fall back on an invalid list", () => {
		expect(numberArray(["1", "x"], [9])).toEqual([9]);
		expect(oneOfArray(["running", "bogus"], states, ["pending"])).toEqual([
			"pending",
		]);
	});
});
