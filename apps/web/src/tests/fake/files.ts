import { faker } from "@faker-js/faker";
import type { Upload } from "@virtool/contracts";
import { createFakeUserNested } from "./user";

/**
 * Create a File object with fake data.
 */
export function createFakeFile(overrides?: Partial<Upload>): Upload {
	const name = overrides?.name ?? `sample_${faker.number.int()}.fastq.gz`;

	return {
		id: faker.number.int(),
		createdAt: faker.date.past(),
		error: null,
		header: null,
		name,
		run: null,
		size: faker.number.int(),
		state: "ready",
		type: "reads",
		uploadedAt: faker.date.past(),
		user: createFakeUserNested(),
		...overrides,
	};
}
