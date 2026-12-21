import { rowIdSchema } from "@virtool/contracts";
import { z } from "zod";

/**
 * Row ids a search leaves out, such as the current members of a reference.
 * Capped so a caller cannot send an unbounded list.
 */
export const excludeIdsSchema = z.array(rowIdSchema).max(1000).default([]);
