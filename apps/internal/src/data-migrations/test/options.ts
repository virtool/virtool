import type { TestDatabase } from "@virtool/data/db/test/fixtures";
import { createLogger } from "@virtool/logger";
import { MemoryStorage } from "@virtool/storage";

import type { RunDataMigrationOptions } from "../run";

/**
 * Build the options to execute a data migration against a test database.
 *
 * By default, the logger is silent, the signal is never aborted, and the
 * storage is empty.
 */
export function createTestOptions(
	database: TestDatabase,
	overrides: Partial<Pick<RunDataMigrationOptions, "signal" | "storage">> = {},
): RunDataMigrationOptions {
	return {
		db: database.db,
		client: database.client,
		logger: createLogger({ name: "test", level: "silent" }),
		signal: new AbortController().signal,
		storage: new MemoryStorage(),
		...overrides,
	};
}
