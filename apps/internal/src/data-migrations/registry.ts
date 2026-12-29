import { droppedUploadState } from "./bodies/dropped-upload-state";
import { forcedPasswordReset } from "./bodies/forced-password-reset";
import { legacyIdentities } from "./bodies/legacy-identities";
import { ownerlessRows } from "./bodies/ownerless-rows";
import { passkeyCredentialUniqueness } from "./bodies/passkey-credential-uniqueness";
import { primaryGroupUniqueness } from "./bodies/primary-group-uniqueness";
import { principalSeed } from "./bodies/principal-seed";
import { retiredUploadState } from "./bodies/retired-upload-state";
import { runInfo } from "./bodies/run-info";
import { sampleNameUniqueness } from "./bodies/sample-name-uniqueness";
import { sampleReadUploads } from "./bodies/sample-read-uploads";
import { totpEnrollmentSetupState } from "./bodies/totp-enrollment-setup-state";
import { uploadClaims } from "./bodies/upload-claims";
import { uploadState } from "./bodies/upload-state";
import { usernameAssignment } from "./bodies/username-assignment";
import { usernameBackfill } from "./bodies/username-backfill";
import type { DataMigrationRegistry } from "./define";

/**
 * Registered data migrations, indexed by their stable key.
 *
 * Keep a body after it ships: databases that have not reached its pair still
 * run it.
 */
export const DATA_MIGRATIONS: DataMigrationRegistry = {
	[legacyIdentities.key]: legacyIdentities,
	[forcedPasswordReset.key]: forcedPasswordReset,
	[passkeyCredentialUniqueness.key]: passkeyCredentialUniqueness,
	[primaryGroupUniqueness.key]: primaryGroupUniqueness,
	[sampleNameUniqueness.key]: sampleNameUniqueness,
	[totpEnrollmentSetupState.key]: totpEnrollmentSetupState,
	[usernameBackfill.key]: usernameBackfill,
	[uploadClaims.key]: uploadClaims,
	[principalSeed.key]: principalSeed,
	[ownerlessRows.key]: ownerlessRows,
	[sampleReadUploads.key]: sampleReadUploads,
	[retiredUploadState.key]: retiredUploadState,
	[droppedUploadState.key]: droppedUploadState,
	[usernameAssignment.key]: usernameAssignment,
	[uploadState.key]: uploadState,
	[runInfo.key]: runInfo,
};
