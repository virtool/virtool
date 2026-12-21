import type { AdministratorRole } from "@administration/types";
import { faker } from "@faker-js/faker";
import type { Settings } from "@virtool/contracts";

export const administratorRoles: AdministratorRole[] = [
	{
		description: "Manage who is an administrator and what they can do.",
		id: "full",
		name: "Full",
	},
	{
		description: "Manage instance settings.",
		id: "settings",
		name: "Settings",
	},
	{
		description: "Create user accounts. Control activation of user accounts.",
		id: "users",
		name: "Users",
	},
	{
		description:
			"Provides ability to:\n    - Manage HMMs and common references.\n    - View all running jobs.\n    - Cancel any job.",
		id: "base",
		name: "Base",
	},
];

/**
 * Create fake settings
 *
 * @param overrides - optional properties for creating fake settings with specific values
 */
export function createFakeSettings(overrides?: Partial<Settings>): Settings {
	const defaultSettings: Settings = {
		cacheStorageBudget: 100 * 1000 ** 3,
		defaultSourceTypes: [faker.word.noun({ strategy: "any-length" })],
		enableSentry: faker.datatype.boolean(),
		hasNcbiApiKey: false,
		ncbiAvailability: "unconfigured",
		maxUploadSize: 5_000_000_000,
		minimumPasswordLength: 15,
		mfaPolicy: "optional",
		sampleAllRead: faker.datatype.boolean(),
		sampleAllWrite: faker.datatype.boolean(),
		sampleGroup: "none",
		sampleGroupRead: faker.datatype.boolean(),
		sampleGroupWrite: faker.datatype.boolean(),
		uploadSweepAgeDays: 30,
		uploadSweepEnabled: true,
	};

	return { ...defaultSettings, ...overrides };
}
