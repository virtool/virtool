import { randomBytes } from "node:crypto";

import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import { createEmitter } from "../../events/emit";
import { testLogger } from "../../test/logger";
import type { Db, PgClient } from "../pg";
import * as schema from "../schema";

/** A second connection to a {@link TestDatabase}, and the way to close it. */
export type TestConnection = {
	db: Db;
	client: PgClient;
	close: () => Promise<void>;
};

/** An isolated Postgres database, seeded with the schema, for one test file. */
export type TestDatabase = {
	db: Db;
	client: PgClient;
	/**
	 * Open another connection to the same database.
	 *
	 * The fixture's own pool is `max: 1`, so two operations a test awaits
	 * concurrently do not reach Postgres concurrently — they queue in the driver
	 * and run one after the other. Anything asserting on what Postgres does when
	 * two sessions genuinely contend for a row — `FOR UPDATE SKIP LOCKED`, a lock
	 * wait, an advisory lock — needs a session of its own or it proves nothing.
	 *
	 * Hand `close` to `onTestFinished`. `drop` forces the database closed and so
	 * will take an unclosed one with it, but only at the end of the file.
	 */
	connect: () => TestConnection;
	drop: () => Promise<void>;
};

/** Options for {@link createTestDatabase}. */
export type TestDatabaseOptions = {
	/**
	 * Called with every statement the connection sends, so a test can count the
	 * round trips an operation costs. Off unless a test asks for it — it fires on
	 * the driver's hot path.
	 */
	onQuery?: (query: string) => void;
};

/**
 * Schema that production still has but the mirror no longer declares. A column
 * leaves the mirror one release before a migration drops it, because Drizzle
 * names every declared column and a running server must never name a dropped
 * one. Applying it here keeps test databases equal to migrated ones.
 */
const RETIRED_SCHEMA = [
	`ALTER TABLE "users" ADD COLUMN "handle" text DEFAULT '' NOT NULL`,
	`ALTER TABLE "users" ADD COLUMN "display_username" text`,
	`CREATE UNIQUE INDEX "users_handle_lower_unique" ON "users" USING btree (lower("handle")) WHERE "users"."handle" <> ''`,
	`ALTER TABLE "uploads" ADD COLUMN "removed" boolean DEFAULT false NOT NULL`,
	`ALTER TABLE "uploads" ADD COLUMN "removed_at" timestamp`,
	`ALTER TABLE "uploads" ADD COLUMN "reserved" boolean DEFAULT false NOT NULL`,
	`CREATE TABLE "sample_uploads" (
		"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
		"sample" text NOT NULL,
		"sample_id" bigint,
		"upload_id" integer NOT NULL,
		"index" integer NOT NULL,
		CONSTRAINT "sample_uploads_upload_id_key" UNIQUE("upload_id")
	)`,
];

/**
 * The DDL for the whole schema, derived by diffing an empty schema against
 * ours. Cached because generating it costs more than running it, and every
 * test file in a worker needs the same statements.
 */
let ddl: Promise<string[]> | undefined;

function getDdl(): Promise<string[]> {
	// drizzle-kit is a test-only dependency, imported lazily so it never reaches
	// a production bundle. This materializes the schema into a throwaway
	// database in one diff — it is not the migration path, which is
	// `packages/data/drizzle` applied by `apps/internal`'s `migrate` subcommand.
	ddl ??= import("drizzle-kit/api").then(
		({ generateDrizzleJson, generateMigration }) =>
			generateMigration(
				generateDrizzleJson({}),
				generateDrizzleJson(schema as never),
			),
	);

	return ddl;
}

/**
 * Create a fresh, isolated database and apply the schema to it.
 *
 * Vitest runs test files in parallel workers against a single Postgres
 * container. Each file therefore gets its own database rather than sharing
 * `public`, so that seeding in one file cannot be seen — or truncated — by
 * another.
 *
 * This also installs the process-wide client-event emitter on the new
 * connection, so a mutation that calls `emit` reaches the same database the
 * test is asserting against. Vitest's module registry is per file, as this
 * fixture is, so no two files can race on the handle. A test that mocks the
 * emit module must provide both `emit` and `createEmitter` because this setup
 * calls the latter.
 */
export async function createTestDatabase(
	options: TestDatabaseOptions = {},
): Promise<TestDatabase> {
	const statements = await getDdl();

	const url = new URL(process.env.VT_POSTGRES_URL as string);
	const name = `test_${randomBytes(8).toString("hex")}`;

	const admin = postgres(url.toString(), { max: 1 });
	await admin.unsafe(`create database "${name}"`);

	url.pathname = `/${name}`;
	const client = postgres(url.toString(), {
		max: 1,
		...(options.onQuery && {
			debug: (_connection, query) => options.onQuery?.(query),
		}),
	});

	for (const statement of [...statements, ...RETIRED_SCHEMA]) {
		await client.unsafe(statement);
	}

	function connect(): TestConnection {
		const extra = postgres(url.toString(), { max: 1 });

		return {
			db: drizzle(extra, { schema }),
			client: extra,
			close: () => extra.end(),
		};
	}

	async function drop(): Promise<void> {
		await client.end();
		await admin.unsafe(`drop database if exists "${name}" with (force)`);
		await admin.end();
	}

	createEmitter({ client, logger: testLogger });

	return { db: drizzle(client, { schema }), client, connect, drop };
}
