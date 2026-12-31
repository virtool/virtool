/**
 * Search param serialization and coercion helpers for route `validateSearch`
 * functions.
 *
 * `validateSearch` is a critical route export: the router calls it synchronously
 * while matching, so whatever it imports lands in the eager bundle every page
 * load pays for. Zod schemas here cost ~108 KB of that bundle, so search params
 * are validated with these dependency-free helpers instead. Keep this module
 * free of dependencies for the same reason.
 *
 * URLs carry no JSON. {@link parseSearch} gives only strings, so the helpers
 * coerce them. They also take typed values, because the router
 * validates the search objects that links and navigations supply. Older links
 * encoded params as JSON (`?state=["running"]`, `?term="2024"`), and the
 * helpers still read them.
 *
 * Every helper takes `unknown` and falls back rather than throwing — a
 * malformed URL should render the page, not an error boundary.
 *
 * Type validators' inputs as `Partial<Search> & SearchSchemaInput` and their
 * results as `Search` so links can supply only the parameters they change.
 */

import { isCalendarDate } from "@app/date";

/**
 * Parse a query string into search params, for the router's `parseSearch`.
 *
 * A repeated key gives a string array. A single occurrence gives a string, so
 * array helpers must also accept one bare value.
 */
export function parseSearch(searchStr: string): Record<string, unknown> {
	const search: Record<string, string | string[]> = Object.create(null);

	for (const [key, value] of new URLSearchParams(searchStr)) {
		const previous = search[key];

		if (previous === undefined) {
			search[key] = value;
		} else if (Array.isArray(previous)) {
			previous.push(value);
		} else {
			search[key] = [previous, value];
		}
	}

	return search;
}

/**
 * Serialize search params to a query string, for the router's
 * `stringifySearch`.
 *
 * Arrays become repeated keys. An empty array becomes the key with an empty
 * value, so it stays distinct from an absent param that falls back to a
 * non-empty default. Nested objects throw, because they have no plain-text
 * form.
 */
export function stringifySearch(search: Record<string, unknown>): string {
	const params = new URLSearchParams();

	for (const [key, value] of Object.entries(search)) {
		if (value === undefined) {
			continue;
		}

		if (Array.isArray(value)) {
			if (value.length === 0) {
				params.append(key, "");
			}

			for (const item of value) {
				params.append(key, stringifyValue(key, item));
			}
		} else {
			params.append(key, stringifyValue(key, value));
		}
	}

	const searchStr = params.toString();

	return searchStr ? `?${searchStr}` : "";
}

function stringifyValue(key: string, value: unknown): string {
	if (
		typeof value === "string" ||
		typeof value === "number" ||
		typeof value === "boolean"
	) {
		return String(value);
	}

	throw new TypeError(
		`Search param "${key}" must be a string, number, boolean, or an array of them`,
	);
}

/**
 * Remove the quotes the JSON encoding put around a string that was itself
 * valid JSON, such as `"2024"` or `"true"`.
 *
 * That encoding quoted no other string, so a value like `"foo"` stays as it is.
 */
function unquote(value: string): string {
	if (value.length < 2 || !value.startsWith('"') || !value.endsWith('"')) {
		return value;
	}

	try {
		const parsed: unknown = JSON.parse(value);

		if (typeof parsed === "string") {
			JSON.parse(parsed);
			return parsed;
		}
	} catch {
		// Not a string the JSON encoding quoted.
	}

	return value;
}

function toNumber(value: unknown): number | undefined {
	if (typeof value === "number") {
		return Number.isFinite(value) ? value : undefined;
	}

	if (typeof value === "string" && value.trim() !== "") {
		const parsed = Number(value);
		return Number.isFinite(parsed) ? parsed : undefined;
	}

	return undefined;
}

/**
 * Read a list param: an array, a bare value as a one-item list, an empty
 * string as an empty list, or a JSON array from an older link.
 */
function toList(value: unknown): unknown[] | undefined {
	if (Array.isArray(value)) {
		return value;
	}

	if (typeof value !== "string") {
		return undefined;
	}

	if (value === "") {
		return [];
	}

	if (value.startsWith("[")) {
		try {
			const parsed: unknown = JSON.parse(value);

			if (Array.isArray(parsed)) {
				return parsed;
			}
		} catch {
			// Not a JSON array, so a bare value.
		}
	}

	return [value];
}

export function str(value: unknown, fallback: string): string {
	return typeof value === "string" ? unquote(value) : fallback;
}

export function strOptional(value: unknown): string | undefined {
	return typeof value === "string" ? unquote(value) : undefined;
}

export function num(value: unknown, fallback: number): number {
	return toNumber(value) ?? fallback;
}

/**
 * Coerce a number, discarding one outside `[min, max]`.
 *
 * A cutoff a hand-edited URL puts out of range would silently filter a list to
 * nothing, so it reads as absent and the fallback stands.
 */
export function numInRange(
	value: unknown,
	min: number,
	max: number,
	fallback: number,
): number {
	const parsed = toNumber(value);

	return parsed !== undefined && parsed >= min && parsed <= max
		? parsed
		: fallback;
}

/** Coerce the id of a record, discarding anything but a positive integer. */
export function rowIdOptional(value: unknown): number | undefined {
	const parsed = toNumber(value);

	return parsed !== undefined && Number.isInteger(parsed) && parsed > 0
		? parsed
		: undefined;
}

export function bool(value: unknown, fallback: boolean): boolean {
	if (value === true || value === "true") {
		return true;
	}

	if (value === false || value === "false") {
		return false;
	}

	return fallback;
}

export function numberArray(value: unknown, fallback: number[]): number[] {
	const list = toList(value);

	if (list === undefined) {
		return fallback;
	}

	const numbers = list.map(toNumber);

	return numbers.every((item) => item !== undefined)
		? (numbers as number[])
		: fallback;
}

export function stringArray(value: unknown, fallback: string[]): string[] {
	const list = toList(value);

	return list?.every((item) => typeof item === "string")
		? (list as string[])
		: fallback;
}

export function oneOf<T extends string>(
	value: unknown,
	allowed: ReadonlyArray<T>,
	fallback: T,
): T {
	return allowed.includes(value as T) ? (value as T) : fallback;
}

export function oneOfOptional<T extends string>(
	value: unknown,
	allowed: ReadonlyArray<T>,
): T | undefined {
	return allowed.includes(value as T) ? (value as T) : undefined;
}

export function oneOfArray<T extends string>(
	value: unknown,
	allowed: ReadonlyArray<T>,
	fallback: T[],
): T[] {
	const list = toList(value);

	return list?.every((item) => allowed.includes(item as T))
		? (list as T[])
		: fallback;
}

/**
 * Coerce a `yyyy-MM-dd` calendar date, discarding anything else.
 *
 * This validates only the parameter shape; `getDateFilter` later rejects
 * impossible dates and incomplete ranges.
 */
export function calendarDate(value: unknown): string | undefined {
	return typeof value === "string" && isCalendarDate(value) ? value : undefined;
}
