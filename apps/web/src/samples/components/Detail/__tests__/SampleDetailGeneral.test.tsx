import { screen } from "@testing-library/react";
import { createFakeSample } from "@tests/fake/samples";
import { mockFindLabels } from "@tests/server-fn/labels";
import { mockGetSample } from "@tests/server-fn/samples";
import { renderRoute } from "@tests/setup";
import { describe, expect, it } from "vitest";

describe("<SampleDetailGeneral />", () => {
	it("links to the run of the sample", async () => {
		const sample = createFakeSample({ run: { id: 5, name: "Spring" } });
		mockGetSample(sample);
		mockFindLabels([]);

		await renderRoute(`/samples/${sample.id}/general`);

		expect(await screen.findByRole("link", { name: "Spring" })).toHaveAttribute(
			"href",
			"/runs/5",
		);
	});

	it("says when no run was detected", async () => {
		const sample = createFakeSample({ run: null });
		mockGetSample(sample);
		mockFindLabels([]);

		await renderRoute(`/samples/${sample.id}/general`);

		expect(
			await screen.findByRole("row", { name: "Run Not detected" }),
		).toBeInTheDocument();
	});
});
