import { z } from "zod";

/** The part of a request that carries the fields. */
export type RequestLocation = "body" | "query";

/** A row of a request table. Backticks in the rule mark code. */
type SchemaRow = {
  name: string;
  type: string;
  rule: string;
};

type JsonSchema = z.core.JSONSchema.BaseSchema;

function formatList(values: unknown[]): string {
  const items = values.map((value) => `\`${value}\``);
  if (items.length < 3) {
    return items.join(" or ");
  }
  return `${items.slice(0, -1).join(", ")}, or ${items.at(-1)}`;
}

function getType(name: string, schema: JsonSchema, location: RequestLocation): string {
  if (typeof schema.documentedType === "string") {
    return schema.documentedType;
  }
  if (schema.type === "array") {
    const itemType = getType(name, schema.items as JsonSchema, location);
    return location === "query" ? itemType : `array of ${itemType}s`;
  }
  if (typeof schema.type !== "string") {
    throw new Error(`Set documentedType on "${name}". Its schema has no single type.`);
  }
  return schema.type;
}

function getNumberLimit(schema: JsonSchema): string | null {
  const minimum =
    schema.minimum ??
    (schema.exclusiveMinimum === undefined ? undefined : Number(schema.exclusiveMinimum) + 1);

  // Zod gives every integer the safe integer range.
  const hasMinimum = minimum !== undefined && minimum !== Number.MIN_SAFE_INTEGER;
  const hasMaximum =
    schema.maximum !== undefined && schema.maximum !== Number.MAX_SAFE_INTEGER;

  if (hasMinimum && hasMaximum) {
    return `From \`${minimum}\` to \`${schema.maximum}\`.`;
  }
  if (hasMaximum) {
    return `Maximum \`${schema.maximum}\`.`;
  }
  // IDs and page numbers start at 1, so that limit is not worth a sentence.
  if (hasMinimum && minimum !== 1) {
    return `Minimum \`${minimum}\`.`;
  }
  return null;
}

function getArrayLimit({ minItems, maxItems }: JsonSchema): string | null {
  if (minItems !== undefined && maxItems !== undefined) {
    return `From \`${minItems}\` to \`${maxItems}\` values.`;
  }
  if (maxItems !== undefined) {
    return `Maximum \`${maxItems}\` values.`;
  }
  return minItems === undefined ? null : `Minimum \`${minItems}\` values.`;
}

function getStringLimit({ minLength, maxLength }: JsonSchema): string | null {
  if (minLength === 1 && maxLength === undefined) {
    return "Must not be empty.";
  }
  if (minLength !== undefined && maxLength !== undefined) {
    return `From \`${minLength}\` to \`${maxLength}\` characters.`;
  }
  if (maxLength !== undefined) {
    return `Maximum \`${maxLength}\` characters.`;
  }
  return minLength === undefined ? null : `Minimum \`${minLength}\` characters.`;
}

function getRule(
  name: string,
  schema: JsonSchema,
  isRequired: boolean,
  location: RequestLocation,
): string {
  if (!schema.description) {
    throw new Error(`Add a description to "${name}".`);
  }

  // An empty default is the same as no value, so it reads as optional.
  const isEmptyDefault =
    schema.default === undefined ||
    schema.default === "" ||
    (Array.isArray(schema.default) && schema.default.length === 0);

  return [
    isRequired && "Required.",
    !isRequired && isEmptyDefault && "Optional.",
    schema.description,
    schema.type === "array" && location === "query" && "Can repeat.",
    schema.enum && `One of ${formatList(schema.enum)}.`,
    getNumberLimit(schema),
    getArrayLimit(schema),
    getStringLimit(schema),
    !isRequired && !isEmptyDefault && `Defaults to \`${schema.default}\`.`,
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * Get the table rows that document the fields of a request schema, with the
 * required fields first.
 *
 * Throws when a field has no description, or when its type can't be shown, so
 * that the build fails instead of publishing an incomplete table.
 */
export function getSchemaRows(
  schema: z.ZodObject,
  location: RequestLocation,
): SchemaRow[] {
  // The output mode marks a field with a default as required.
  const { properties = {}, required = [] } = z.toJSONSchema(schema, { io: "input" });

  return Object.entries(properties as Record<string, JsonSchema>)
    .map(([name, property]) => ({
      name,
      type: getType(name, property, location),
      rule: getRule(name, property, required.includes(name), location),
      isRequired: required.includes(name),
    }))
    .sort((a, b) => Number(b.isRequired) - Number(a.isRequired))
    .map(({ name, type, rule }) => ({ name, type, rule }));
}
