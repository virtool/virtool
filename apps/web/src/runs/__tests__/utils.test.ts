import { describe, expect, it } from "vitest";
import { getBlockingGroups } from "../utils";

const bench = { id: 1, legacyId: null, name: "Bench" };
const core = { id: 2, legacyId: null, name: "Core" };

describe("getBlockingGroups", () => {
	it("lets anyone use an instrument with no owning groups", () => {
		expect(getBlockingGroups({ groups: [] }, { groups: [] })).toEqual([]);
	});

	it("lets a member of any owning group use the instrument", () => {
		expect(
			getBlockingGroups({ groups: [core] }, { groups: [bench, core] }),
		).toEqual([]);
	});

	it("gives the owning groups to everyone else", () => {
		expect(getBlockingGroups({ groups: [core] }, { groups: [bench] })).toEqual([
			bench,
		]);
	});
});
