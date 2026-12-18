import { z } from "zod";
import type { AdministratorRoleName } from "./administrators";
import { ADMINISTRATOR_ROLE_NAMES } from "./administrators";
import type { GroupMinimal } from "./groups";
import type { Permissions } from "./permissions";
import type { SearchResult } from "./search";

/**
 * The kind of principal a user row holds.
 *
 * A `human` signs in. A `service` is a remote service. A `system` principal
 * acts for Virtool itself, and the `unknown` principal holds attribution that
 * was lost.
 */
export const USER_KINDS = ["human", "service", "system", "unknown"] as const;

/** A kind of principal; see {@link USER_KINDS}. */
export type UserKind = (typeof USER_KINDS)[number];

/**
 * A user reduced to the fields shown alongside another resource.
 *
 * Only a set-up account can own or act on a resource, so a nested user always
 * has a username.
 */
export const UserNested = z.object({
	/** The unique identifier */
	id: z.number().int(),

	/** The lowercase name the user signs in with */
	username: z.string(),

	/** Whether a person, a service, Virtool, or an unknown principal acted */
	kind: z.enum(USER_KINDS),
});

export type UserNested = z.infer<typeof UserNested>;

/**
 * A user identity that may still be waiting on setup.
 *
 * A `pending` account has a role and group memberships but no credential and
 * no username until it is accepted. A deactivated account is unusable whatever
 * its lifecycle state.
 */
export type UserIdentity =
	| { id: number; lifecycleState: "normal"; username: string }
	| { id: number; lifecycleState: "pending"; username: null };

/** A Virtool user, as the administration views read them. */
export type User = UserIdentity & {
	/** Their administrator role, defining what resources they can modify */
	administratorRole: AdministratorRoleName | null;

	/** Whether the user may sign in */
	active: boolean;

	/** The groups they belong to */
	groups: GroupMinimal[];

	/** When they last changed their password, or `null` for a non-human principal */
	lastPasswordChange: Date | null;

	/** What they may do, their groups' grants folded in */
	permissions: Permissions;

	/** The group whose rights new resources of theirs inherit */
	primaryGroup: GroupMinimal | null;
};

/**
 * A `service` principal, as the administration views read it.
 *
 * It authenticates only with API keys, and its permissions come only from its
 * groups, because it never holds an administrator role.
 */
export type ServiceAccount = Pick<
	SetUpUser,
	"active" | "groups" | "id" | "permissions" | "primaryGroup" | "username"
>;

/** A user as the administrator detail view reads them. */
export type AdministeredUserDetail = User & {
	/** Whether they have confirmed a TOTP enrollment */
	twoFactorEnabled: boolean;
};

/** The workflow the quick-analyze dialog runs by default. */
export type QuickAnalyzeWorkflow = "nuvs" | "pathoscope";

/** The columns a Pathoscope export can carry, in their default order. */
export const PATHOSCOPE_COLUMNS = [
	"name",
	"weight",
	"depth",
	"coverage",
] as const;

/** A column of a Pathoscope export. */
export type PathoscopeColumn = (typeof PATHOSCOPE_COLUMNS)[number];

/**
 * The FASTA headers a reference export can write: the accession alone, or the
 * accession followed by the OTU and isolate names.
 */
export const REFERENCE_EXPORT_FASTA_HEADERS = ["accession", "full"] as const;

/** A FASTA header style for a reference export. */
export type ReferenceExportFastaHeader =
	(typeof REFERENCE_EXPORT_FASTA_HEADERS)[number];

/** The file formats a downloaded reference export table can take. */
export const REFERENCE_EXPORT_TABLE_FORMATS = ["csv", "tsv"] as const;

/** A file format for a downloaded reference export table. */
export type ReferenceExportTableFormat =
	(typeof REFERENCE_EXPORT_TABLE_FORMATS)[number];

/** The ways a time can be shown: "3 days ago", or "2026-09-26 14:03". */
export const TIME_FORMATS = ["relative", "absolute"] as const;

/** A way of showing a time. */
export type TimeFormat = (typeof TIME_FORMATS)[number];

/** The sources an avatar can come from, in the order the UI lists them. */
export const AVATAR_SOURCES = ["initials", "gravatar"] as const;

/** A source for the image that represents a user. */
export type AvatarSource = (typeof AVATAR_SOURCES)[number];

/**
 * A signed-in user's client-side preferences.
 *
 * Stored snake_case in the `users.settings` JSONB column — the data layer maps
 * between the two spellings.
 */
export type AccountSettings = {
	/** The columns a Pathoscope export carries, in order; never empty */
	pathoscopeColumns: PathoscopeColumn[];
	/** Whether pathoscope exports name an OTU by its acronym, when it has one */
	preferAcronym: boolean;
	/** The FASTA header an OTU or isolate export uses unless changed in its menu */
	referenceExportFastaHeader: ReferenceExportFastaHeader;
	/** The format an OTU or isolate table downloads as unless changed in its menu */
	referenceExportTableFormat: ReferenceExportTableFormat;
	quickAnalyzeWorkflow: QuickAnalyzeWorkflow;
	showIds: boolean;
	showVersions: boolean;
	skipQuickAnalyzeDialog: boolean;
	/** Whether times show relative to now or as a date and time */
	timeFormat: TimeFormat;
	/** Where the image that represents the user comes from */
	avatarSource: AvatarSource;
};

/** A user who has completed setup and so has a username. */
export type SetUpUser = Extract<User, { lifecycleState: "normal" }>;

/**
 * The signed-in user's own view of themselves, which is always set up.
 *
 * A {@link SetUpUser} plus the fields only the account holder may read.
 * `email` is never absent: the column is `NOT NULL` defaulting to `""`, and
 * clearing an address writes the empty string rather than a null.
 */
export type Account = SetUpUser & {
	email: string;
	/** Only a human signs in, and every human has a password change date. */
	lastPasswordChange: Date;
	/** A changelog entry is unread when its date is after this watermark. */
	lastSeenChangelogAt: Date;
	settings: AccountSettings;
};

/** The signed-in user's email verification, TOTP, and recovery-code state. */
export type AccountSecurity = {
	/** Whether the current address is verified */
	emailVerified: boolean;
	/** Whether the instance requires every user to use TOTP or a passkey */
	mfaRequired: boolean;
	/** An address waiting for verification; the current address stays active */
	pendingEmail: string | null;
	/** Unused recovery codes, or `null` without TOTP */
	recoveryCodesRemaining: number | null;
	/** Whether the user has confirmed a TOTP enrollment */
	twoFactorEnabled: boolean;
};

/** A page of set-up users. */
export type UserSearchResult = SearchResult & {
	items: SetUpUser[];
};

/**
 * The account states the user administration list can filter by.
 *
 * `invited` is an active account still waiting on its invitation. A
 * deactivated account is `deactivated` whatever its lifecycle state.
 */
export const USER_STATUSES = ["active", "invited", "deactivated"] as const;

/** An account state as the user administration list shows it. */
export type UserStatus = (typeof USER_STATUSES)[number];

/** The role filters of the user administration list: each role, or none. */
export const USER_ROLE_FILTERS = [...ADMINISTRATOR_ROLE_NAMES, "none"] as const;

/** A role filter of the user administration list. */
export type UserRoleFilter = (typeof USER_ROLE_FILTERS)[number];

/** The columns the user administration list can be sorted by. */
export const USER_SORT_FIELDS = [
	"username",
	"email",
	"role",
	"status",
] as const;

/** A column the user administration list can be sorted by. */
export type UserSortField = (typeof USER_SORT_FIELDS)[number];

/** A user as the user administration list reads them, with their email. */
export type AdministeredUser = User & {
	email: string;
};

/** A page of the user administration list. */
export type AdministeredUserSearchResult = SearchResult & {
	items: AdministeredUser[];
};
