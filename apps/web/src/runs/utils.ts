import type {
	Account,
	GroupMinimal,
	Instrument,
	RunOrigin,
} from "@virtool/contracts";

const originDisplayNames: Record<RunOrigin, string> = {
	declared: "Declared",
	detected: "Detected",
};

/** Get the human-readable name of a run's origin. */
export function getRunOriginDisplayName(origin: RunOrigin): string {
	return originDisplayNames[origin];
}

/**
 * Get the groups that keep an account from using an instrument.
 *
 * An instrument with no owning groups is open to everyone, and an owned one
 * only to members of an owning group. An administrator role gives no exemption.
 * The server enforces the same rule.
 *
 * @returns the owning groups when the account is in none of them, or an empty
 *   list when the account may create samples and claim runs
 */
export function getBlockingGroups(
	account: Pick<Account, "groups">,
	instrument: Pick<Instrument, "groups">,
): GroupMinimal[] {
	const memberIds = new Set(account.groups.map((group) => group.id));

	return instrument.groups.some((group) => memberIds.has(group.id))
		? []
		: instrument.groups;
}

/** List the names of groups for use in a sentence. */
export function getGroupNames(groups: GroupMinimal[]): string {
	return groups.map((group) => group.name).join(", ");
}

/**
 * Say who can create samples from something an instrument's owners keep to
 * themselves.
 *
 * @param groups - the groups that own the instrument
 * @param source - what the samples would be created from, such as "this run"
 */
export function getSampleRestrictionMessage(
	groups: GroupMinimal[],
	source: string,
): string {
	return `Only members of ${getGroupNames(groups)} can create samples from ${source}.`;
}
