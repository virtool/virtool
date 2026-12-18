import { describe, expect, it } from "vitest";
import { z } from "zod";
import { getSchemaRows, type RequestLocation } from "./schema";

function getRow(field: z.ZodType, location: RequestLocation = "body") {
  return getSchemaRows(z.object({ field }), location)[0];
}

describe("getSchemaRows", () => {
  it("should put required fields first and keep the schema order", () => {
    const schema = z.object({
      a: z.string().default("").describe("A."),
      b: z.string().describe("B."),
      c: z.string().optional().describe("C."),
      d: z.string().describe("D."),
    });

    expect(getSchemaRows(schema, "body")).toEqual([
      { name: "b", type: "string", rule: "Required. B." },
      { name: "d", type: "string", rule: "Required. D." },
      { name: "a", type: "string", rule: "Optional. A." },
      { name: "c", type: "string", rule: "Optional. C." },
    ]);
  });

  it("should show enum values and a default", () => {
    expect(getRow(z.enum(["x", "y", "z"]).default("y").describe("A letter."))).toEqual({
      name: "field",
      type: "string",
      rule: "A letter. One of `x`, `y`, or `z`. Defaults to `y`.",
    });
  });

  it.each([
    [z.int().positive(), "Required. N."],
    [z.int().nonnegative(), "Required. N. Minimum `0`."],
    [z.int().max(9), "Required. N. Maximum `9`."],
    [z.int().positive().max(100), "Required. N. From `1` to `100`."],
    [z.string().min(1), "Required. N. Must not be empty."],
    [z.string().max(5), "Required. N. Maximum `5` characters."],
    [z.array(z.string()).min(1).max(2), "Required. N. From `1` to `2` values."],
  ])("should show only the limits that the schema sets", (field, rule) => {
    expect(getRow(field.describe("N.")).rule).toBe(rule);
  });

  it("should show an array as a repeated parameter in a query string", () => {
    const field = z.array(z.int()).max(100).default([]).describe("An ID.");

    expect(getRow(field)).toEqual({
      name: "field",
      type: "array of integers",
      rule: "Optional. An ID. Maximum `100` values.",
    });
    expect(getRow(field, "query")).toEqual({
      name: "field",
      type: "integer",
      rule: "Optional. An ID. Can repeat. Maximum `100` values.",
    });
  });

  it("should use the documented type from the field or a schema inside it", () => {
    const union = z.union([z.int(), z.string(), z.null()]).default(null);
    const date = z.string().meta({ documentedType: "date" });

    expect(
      getRow(union.meta({ description: "G.", documentedType: "integer or null" })),
    ).toEqual({
      name: "field",
      type: "integer or null",
      rule: "G. Defaults to `null`.",
    });
    expect(getRow(date.optional().describe("D.")).type).toBe("date");
  });

  it("should throw for a field that it can't document", () => {
    expect(() => getRow(z.string())).toThrow('Add a description to "field".');
    expect(() =>
      getRow(z.union([z.string(), z.int()]).describe("Either.")),
    ).toThrow('Set documentedType on "field".');
  });
});
