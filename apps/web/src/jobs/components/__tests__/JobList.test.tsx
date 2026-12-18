import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createFakeJobMinimal } from "@tests/fake/jobs";
import { mockFindJobs } from "@tests/server-fn/jobs";
import { mockListUsers } from "@tests/server-fn/users";
import { renderRoute } from "@tests/setup";
import { describe, expect, it } from "vitest";

describe("<JobsList />", () => {
	it("should render", async () => {
		const findJobs = mockFindJobs([
			createFakeJobMinimal({
				progress: 100,
				state: "succeeded",
				workflow: "create_sample",
			}),
		]);

		await renderRoute("/jobs");

		const job = await screen.findByText("Create Sample");
		expect(job).toBeInTheDocument();

		// The job is a list item within a semantic list.
		expect(job.closest("li")).not.toBeNull();

		expect(findJobs).toHaveBeenCalled();
	});

	it("should show message when there are no unarchived jobs", async () => {
		const findJobs = mockFindJobs([]);

		await renderRoute("/jobs");

		expect(await screen.findByText("No jobs found")).toBeInTheDocument();

		expect(findJobs).toHaveBeenCalled();
	});

	it("should show message when no jobs match filters", async () => {
		const findJobs = mockFindJobs(
			[createFakeJobMinimal({ progress: 100, state: "succeeded" })],
			0,
		);

		await renderRoute("/jobs");

		expect(
			await screen.findByText("No jobs match your filters."),
		).toBeInTheDocument();

		expect(findJobs).toHaveBeenCalled();
	});

	it("should show the selected states as chips and short counts in the menu", async () => {
		const findJobs = mockFindJobs([], 0, { running: 2, succeeded: 12340 });

		await renderRoute("/jobs");

		expect(
			await screen.findByRole("button", {
				name: "Remove Running state filter",
			}),
		).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "Remove Pending state filter" }),
		).toBeInTheDocument();

		await userEvent.click(screen.getByRole("button", { name: "State" }));

		const succeeded = await screen.findByRole("menuitemcheckbox", {
			name: "Succeeded",
		});
		expect(succeeded).toHaveAttribute("aria-checked", "false");
		expect(within(succeeded).getByText("12.3K")).toBeInTheDocument();

		await userEvent.click(succeeded);

		expect(
			await screen.findByRole("button", {
				name: "Remove Succeeded state filter",
			}),
		).toBeInTheDocument();
		expect(findJobs).toHaveBeenLastCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({
					states: ["pending", "running", "succeeded"],
				}),
			}),
		);
	});

	it("should filter by the selected users", async () => {
		const findJobs = mockFindJobs([]);
		mockListUsers([
			{ id: 3, username: "alice", kind: "human" },
			{ id: 7, username: "bob", kind: "human" },
		]);

		await renderRoute("/jobs");

		await userEvent.click(await screen.findByRole("button", { name: "Users" }));
		await userEvent.click(await screen.findByRole("option", { name: "bob" }));

		expect(
			await screen.findByRole("button", { name: "Remove bob user filter" }),
		).toBeInTheDocument();
		expect(findJobs).toHaveBeenLastCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({ users: [7] }),
			}),
		);
	});
});
