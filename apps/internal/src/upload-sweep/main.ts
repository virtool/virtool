import { createDb } from "@virtool/data/db/pg";
import { getDeletedUploadSweepReport } from "@virtool/data/uploads/data";
import { resolveFileBacked } from "@virtool/env";
import { createLogger } from "@virtool/logger";
import { z } from "zod";

const UploadSweepEnv = z.object({
	VT_POSTGRES_URL: z.string().url(),
});

/**
 * Write to stdout, as JSON, how many objects and rows the upload sweep would
 * delete. This is the dry run: it reads the database and changes nothing.
 */
export async function startUploadSweep(argv: readonly string[]) {
	const [command] = argv;
	if (command !== "report") {
		throw new Error(
			`unknown upload-sweep command ${command ? `"${command}"` : "(none)"}; expected report`,
		);
	}

	const env = UploadSweepEnv.parse(
		resolveFileBacked(Object.keys(UploadSweepEnv.shape), process.env),
	);
	const { client, db } = createDb(
		{ postgresUrl: env.VT_POSTGRES_URL, postgresPoolMax: 1 },
		"upload-sweep",
	);

	try {
		const report = await getDeletedUploadSweepReport(db);
		process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
	} catch (err) {
		createLogger({ name: "upload-sweep" }).fatal(
			{ err },
			"failed to report the upload sweep",
		);
		process.exitCode = 1;
	} finally {
		await client.end();
	}
}
