import type { StorageConfig } from "@virtool/storage";
import { z } from "zod";

/**
 * A string that counts as unset when it is empty.
 *
 * Deployment tooling routinely injects an empty string for a value it has
 * nothing to put in, which must not be sent as a literal credential.
 */
export function optional() {
	return z.preprocess(
		(value) => (value === "" ? undefined : value),
		z.string().optional(),
	);
}

/** The storage keys of a command's environment schema. */
export const STORAGE_ENV_SHAPE = {
	VT_STORAGE_BACKEND: z.enum(["s3", "azure"]),
	VT_STORAGE_S3_BUCKET: optional(),
	VT_STORAGE_S3_REGION: optional(),
	VT_STORAGE_S3_ENDPOINT: optional(),
	VT_STORAGE_S3_ACCESS_KEY_ID: optional(),
	VT_STORAGE_S3_SECRET_ACCESS_KEY: optional(),
	VT_STORAGE_AZURE_ACCOUNT: optional(),
	VT_STORAGE_AZURE_CONTAINER: optional(),
	VT_STORAGE_AZURE_ACCESS_KEY: optional(),
	VT_STORAGE_AZURE_ENDPOINT: optional(),
};

type StorageEnvValues = z.infer<z.ZodObject<typeof STORAGE_ENV_SHAPE>>;

function requirePresent(
	ctx: z.RefinementCtx,
	key: keyof StorageEnvValues,
	value: string | undefined,
	backend: string,
): boolean {
	if (value) {
		return true;
	}

	ctx.addIssue({
		code: "custom",
		path: [key],
		message: `${key} is required when VT_STORAGE_BACKEND=${backend}`,
	});

	return false;
}

/** Build the storage configuration, adding an issue for each missing value. */
export function buildStorageConfig(
	raw: StorageEnvValues,
	ctx: z.RefinementCtx,
): StorageConfig {
	if (raw.VT_STORAGE_BACKEND === "s3") {
		const accessKeyId = raw.VT_STORAGE_S3_ACCESS_KEY_ID;
		const secretAccessKey = raw.VT_STORAGE_S3_SECRET_ACCESS_KEY;

		let ok = requirePresent(
			ctx,
			"VT_STORAGE_S3_BUCKET",
			raw.VT_STORAGE_S3_BUCKET,
			"s3",
		);

		// Both empty means the AWS credential chain supplies an IAM role. Exactly
		// one set is always a mistake, and silently ignoring the odd one out would
		// send the process to production authenticating as the wrong principal.
		if (Boolean(accessKeyId) !== Boolean(secretAccessKey)) {
			ctx.addIssue({
				code: "custom",
				path: ["VT_STORAGE_S3_ACCESS_KEY_ID"],
				message:
					"VT_STORAGE_S3_ACCESS_KEY_ID and VT_STORAGE_S3_SECRET_ACCESS_KEY must be set together, or both left empty to use IAM role credentials",
			});
			ok = false;
		}

		if (!ok) {
			return z.NEVER;
		}

		return {
			kind: "s3",
			bucket: raw.VT_STORAGE_S3_BUCKET as string,
			region: raw.VT_STORAGE_S3_REGION,
			// Left unset for real AWS, which the SDK resolves from the region.
			endpoint: raw.VT_STORAGE_S3_ENDPOINT,
			accessKeyId,
			secretAccessKey,
		};
	}

	const hasAccount = requirePresent(
		ctx,
		"VT_STORAGE_AZURE_ACCOUNT",
		raw.VT_STORAGE_AZURE_ACCOUNT,
		"azure",
	);
	const hasContainer = requirePresent(
		ctx,
		"VT_STORAGE_AZURE_CONTAINER",
		raw.VT_STORAGE_AZURE_CONTAINER,
		"azure",
	);

	if (!hasAccount || !hasContainer) {
		return z.NEVER;
	}

	return {
		kind: "azure",
		account: raw.VT_STORAGE_AZURE_ACCOUNT as string,
		container: raw.VT_STORAGE_AZURE_CONTAINER as string,
		accessKey: raw.VT_STORAGE_AZURE_ACCESS_KEY,
		endpoint: raw.VT_STORAGE_AZURE_ENDPOINT,
	};
}
