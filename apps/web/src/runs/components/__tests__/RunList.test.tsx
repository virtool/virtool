import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createFakeRun } from "@tests/fake/runs";
import { createFakeUserNested } from "@tests/fake/user";
import { mockFindRuns } from "@tests/server-fn/runs";
import { renderRoute } from "@tests/setup";
import { describe, expect, it } from "vitest";

describe("<RunList />", () => {
	it("lists runs and links to them", async () => {
		const run = createFakeRun({
			flowcell: "000000000-A1B2C",
			name: "Spring",
			technician: createFakeUserNested({ kind: "human", username: "bob" }),
		});
		mockFindRuns([run]);

		await renderRoute("/runs");

		expect(await screen.findByRole("link", { name: "Spring" })).toHaveAttribute(
			"href",
			`/runs/${run.id}`,
		);
		expect(screen.getByText("000000000-A1B2C")).toBeInTheDocument();
		expect(screen.getByText("bob")).toBeInTheDocument();
		expect(screen.getByRole("link", { name: "Instruments" })).toHaveAttribute(
			"href",
			"/runs/instruments",
		);
	});

	it("puts the search term in the url", async () => {
		mockFindRuns([]);
		const { router } = await renderRoute("/runs");

		await userEvent.type(
			await screen.findByRole("textbox", { name: "Search runs" }),
			"A1B",
		);

		await waitFor(() =>
			expect(router.state.location.search).toMatchObject({ term: "A1B" }),
		);
		expect(await screen.findByText("No matching runs")).toBeInTheDocument();
	});
});
