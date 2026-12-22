/**
 * The group-access policies a newly created sample can be assigned.
 *
 * `settings.sample_group` is a `text` column closed by the
 * `ck_settings_sample_group` CHECK constraint; this is the one declaration of
 * what that constraint admits, imported by the schema mirror rather than
 * restated there.
 */
export const sampleGroups = [
	"none",
	"force_choice",
	"users_primary_group",
] as const;

/** The group-access policy applied to a newly created sample. */
export type SampleGroup = (typeof sampleGroups)[number];

/**
 * The instance MFA policies.
 *
 * `settings.mfa_policy` is a `text` column closed by the
 * `ck_settings_mfa_policy` CHECK constraint; this is the one declaration of
 * what that constraint admits.
 *
 * Under `required`, a signed-in user without TOTP can only enroll or sign out.
 */
export const mfaPolicies = ["optional", "required"] as const;

/** The instance MFA policy. */
export type MfaPolicy = (typeof mfaPolicies)[number];

/**
 * Whether the stored NCBI API key can be used.
 *
 * `configuration_error` means a key is stored but the encryption key this
 * instance runs with cannot decrypt it. GenBank lookups fall back to the
 * anonymous rate limit, so the state is reported rather than thrown.
 */
export type NcbiAvailability = "unconfigured" | "ready" | "configuration_error";

/** Aggregate workflow-cache usage recorded at one hourly sampling point. */
export type CacheUsageSnapshot = {
	cacheCount: number;
	recordedAt: Date;
	totalSize: number;
};

/** A recorded aggregate of upload rows, split by whether the upload sweep would delete them. */
export type UploadUsageSnapshot = {
	recordedAt: Date;
	/** Upload rows that the sweep would delete or finish the removal of. */
	pendingCount: number;
	/** All other upload rows. */
	keptCount: number;
	/** Recorded bytes of the pending rows that have a storage key. */
	pendingSize: number;
	/** Recorded bytes of the kept rows that have a storage key. */
	keptSize: number;
};

/**
 * The instance settings singleton, as an administration client reads it.
 *
 * Every stored setting except the NCBI API key, which is a credential:
 * `hasNcbiApiKey` reports only whether one is configured, `ncbiAvailability`
 * whether it can be decrypted, and the key itself never crosses the wire in
 * either form. A client writes a new key or clears it, and never reads one
 * back. `apps/web`'s settings server functions do that narrowing.
 *
 * Distinct from {@link WorkflowSettings}, which is what the jobs API serves to
 * a workflow and carries no NCBI field at all.
 */
export type Settings = {
	/**
	 * The object-storage budget, in bytes, the LRU cache eviction task keeps the
	 * cache store under.
	 */
	cacheStorageBudget: number;
	defaultSourceTypes: string[];
	enableSentry: boolean;
	hasNcbiApiKey: boolean;
	/** The maximum accepted upload size, in bytes. */
	maxUploadSize: number;
	minimumPasswordLength: number;
	mfaPolicy: MfaPolicy;
	ncbiAvailability: NcbiAvailability;
	sampleAllRead: boolean;
	sampleAllWrite: boolean;
	sampleGroup: SampleGroup;
	sampleGroupRead: boolean;
	sampleGroupWrite: boolean;
	/** How old an unfinished upload must be, in days, before the sweep deletes it. */
	uploadSweepAgeDays: number;
	/** Whether the hourly upload sweep deletes uploads. */
	uploadSweepEnabled: boolean;
};
