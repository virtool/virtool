import { faker } from "@faker-js/faker";
import type { Instrument, Run } from "@virtool/contracts";
import { createFakeUserNested } from "./user";

/** Create an instrument that no group owns. */
export function createFakeInstrument(
	overrides?: Partial<Instrument>,
): Instrument {
	const serial = `M${faker.string.numeric(5)}`;

	return {
		id: faker.number.int(),
		createdAt: faker.date.past(),
		groups: [],
		model: "MiSeq",
		name: serial,
		runCount: 1,
		serial,
		...overrides,
	};
}

/** Create a detected run with no technician. */
export function createFakeRun(overrides?: Partial<Run>): Run {
	const { id, name, serial } = createFakeInstrument();

	return {
		id: faker.number.int(),
		autoCreate: false,
		createdAt: faker.date.past(),
		entries: [],
		firstSeenAt: faker.date.past(),
		flowcell: `000000000-${faker.string.alphanumeric({ casing: "upper", length: 5 })}`,
		group: null,
		instrument: { id, name, serial },
		libraryType: "normal",
		name: `run_${faker.string.uuid()}`,
		origin: "detected",
		runNumber: faker.number.int({ max: 999, min: 1 }),
		technician: null,
		updatedAt: faker.date.past(),
		user: createFakeUserNested(),
		...overrides,
	};
}
