import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createFakeAnalysisMinimal } from "@tests/fake/analyses";
import { createFakeHmmSearchResults } from "@tests/fake/hmm";
import { createFakeIndexMinimal } from "@tests/fake/indexes";
import { createFakeSample } from "@tests/fake/samples";
import { createFakeSubtractionNested } from "@tests/fake/subtractions";
import {
	mockFindAnalyses,
	mockListAnalysisUsers,
} from "@tests/server-fn/analyses";
import { mockFindHmms } from "@tests/server-fn/hmm";
import { mockListReadyIndexes } from "@tests/server-fn/indexes";
import { mockGetSample } from "@tests/server-fn/samples";
import { mockListSubtractionsShortlist } from "@tests/server-fn/subtractions";
import { renderRoute } from "@tests/setup";
import { takeShot } from "@tests/shot";
import { it } from "vitest";
import { page } from "vitest/browser";

it.each([
	["narrow", 1100],
	["wide", 1680],
])("analysis list on a %s screen", async (_, width) => {
	const sample = createFakeSample();
	const nested = { id: sample.id, name: sample.name };

	mockGetSample(sample);
	mockFindHmms(createFakeHmmSearchResults());
	mockListAnalysisUsers([]);
	mockListReadyIndexes([createFakeIndexMinimal()]);
	mockListSubtractionsShortlist([createFakeSubtractionNested()]);
	mockFindAnalyses([
		createFakeAnalysisMinimal({
			reference: { id: 1, name: "Plant Viruses Updates" },
			sample: nested,
			subtractions: [{ id: 1, name: "Arabidopsis thaliana", ready: true }],
			workflowVersion: null,
		}),
		createFakeAnalysisMinimal({
			reference: { id: 1, name: "Plant Viruses Updates" },
			sample: nested,
			subtractions: [
				"Arabidopsis thaliana",
				"Nicotiana benthamiana",
				"Solanum lycopersicum",
				"Vitis vinifera",
			].map((name, index) => ({ id: index + 1, name, ready: true })),
			workflow: "nuvs",
		}),
		createFakeAnalysisMinimal({
			reference: { id: 2, name: "Plant Viruses" },
			sample: nested,
			subtractions: [],
		}),
	]);

	await page.viewport(width, 700);
	await renderRoute(`/samples/${sample.id}/analyses`);
	await screen.findByText("Showing 3 of 3 analyses");

	await userEvent.click(
		screen.getByRole("button", { name: "Version not recorded" }),
	);
	await screen.findByRole("dialog");

	await takeShot();
});
