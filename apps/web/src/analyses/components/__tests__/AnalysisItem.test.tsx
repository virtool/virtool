import AnalysisItem from "@analyses/components/AnalysisItem";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createFakeAccount } from "@tests/fake/account";
import { createFakeAnalysisMinimal } from "@tests/fake/analyses";
import { createFakeSample } from "@tests/fake/samples";
import { mockDeleteAnalysis } from "@tests/server-fn/analyses";
import { mockGetSample } from "@tests/server-fn/samples";
import { mockGetAccount } from "@tests/server-fn/users";
import { MemoryRouter, renderWithProviders } from "@tests/setup";
import {
	type AnalysisMinimal,
	CLIENT_ERROR_NAME,
	type JobState,
} from "@virtool/contracts";
import { beforeEach, describe, expect, it } from "vitest";

describe("<AnalysisItem />", () => {
	beforeEach(() => {
		mockGetAccount(createFakeAccount({ administratorRole: "full" }));
		mockGetSample(createFakeSample());
	});

	function renderItem(overrides: Partial<AnalysisMinimal>) {
		renderWithProviders(
			<MemoryRouter>
				<table>
					<tbody>
						<AnalysisItem analysis={createFakeAnalysisMinimal(overrides)} />
					</tbody>
				</table>
			</MemoryRouter>,
		);
	}

	function withJob(state: JobState, ready: boolean): Partial<AnalysisMinimal> {
		const { job } = createFakeAnalysisMinimal();

		return { ready, job: job && { ...job, state } };
	}

	/**
	 * The remove button only ever appears once the account query resolves, so
	 * its absence means nothing until that has had a chance to happen. Waiting
	 * for the find to time out is what makes these assertions non-vacuous.
	 */
	async function expectNoRemoveButton() {
		await expect(
			screen.findByRole("button", { name: "Delete" }),
		).rejects.toThrow();
	}

	it("offers removal for a finished analysis", async () => {
		renderItem(withJob("succeeded", true));

		expect(
			await screen.findByRole("button", { name: "Delete" }),
		).toBeInTheDocument();
	});

	it.each<JobState>(["pending", "running"])(
		"withholds removal while the job is %s",
		async (state) => {
			renderItem(withJob(state, false));

			expect(await screen.findByRole("progressbar")).toBeInTheDocument();
			await expectNoRemoveButton();
		},
	);

	describe("deletion", () => {
		async function openDialog(overrides: Partial<AnalysisMinimal> = {}) {
			renderItem({ id: 42, workflow: "pathoscope", ...overrides });

			await userEvent.click(
				await screen.findByRole("button", { name: "Delete" }),
			);

			return screen.findByRole("alertdialog");
		}

		it("opens a dialog without deleting", async () => {
			const deleteAnalysis = mockDeleteAnalysis();

			const dialog = await openDialog({
				sample: { id: 7, name: "Grapevine 12" },
			});

			expect(
				within(dialog).getByRole("heading", { name: "Delete Analysis" }),
			).toBeInTheDocument();
			expect(dialog).toMatchTextContent(
				"Are you sure you want to delete the Pathoscope analysis of Grapevine 12? You can't undo this action.",
			);
			expect(deleteAnalysis).not.toHaveBeenCalled();
		});

		it("leaves out the sample when it has no name", async () => {
			const dialog = await openDialog({ sample: { id: 7, name: "" } });

			expect(dialog).toMatchTextContent(
				"Are you sure you want to delete the Pathoscope analysis? You can't undo this action.",
			);
		});

		it("deletes the analysis and closes when confirmed", async () => {
			const deleteAnalysis = mockDeleteAnalysis();

			const dialog = await openDialog();
			await userEvent.click(
				within(dialog).getByRole("button", { name: "Confirm" }),
			);

			await waitFor(() =>
				expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument(),
			);
			expect(deleteAnalysis).toHaveBeenCalledOnce();
			expect(deleteAnalysis).toHaveBeenCalledWith({
				data: { analysisId: 42 },
			});
		});

		it("does not delete when cancelled", async () => {
			const deleteAnalysis = mockDeleteAnalysis();

			const dialog = await openDialog();
			await userEvent.click(
				within(dialog).getByRole("button", { name: "Cancel" }),
			);

			await waitFor(() =>
				expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument(),
			);
			expect(deleteAnalysis).not.toHaveBeenCalled();
		});

		it("shows a refusal from the server and stays open", async () => {
			const refusal = new Error("Analysis is still running");
			refusal.name = CLIENT_ERROR_NAME;
			mockDeleteAnalysis().mockRejectedValue(refusal);

			const dialog = await openDialog();
			await userEvent.click(
				within(dialog).getByRole("button", { name: "Confirm" }),
			);

			expect(await within(dialog).findByRole("alert")).toMatchTextContent(
				"Analysis is still running",
			);
			expect(screen.getByRole("alertdialog")).toBeInTheDocument();
		});
	});

	it("labels the version of an unfinished analysis as pending", async () => {
		renderItem({ ready: false, workflowVersion: null });

		expect(await screen.findByText("Pending")).toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: "Version not recorded" }),
		).not.toBeInTheDocument();
	});

	it("explains a version that was never recorded", async () => {
		renderItem({ ready: true, workflowVersion: null });

		await userEvent.click(
			await screen.findByRole("button", { name: "Version not recorded" }),
		);

		expect(await screen.findByRole("dialog")).toMatchTextContent(
			/before workflows started reporting their versions/,
		);
	});

	it("links the reference and subtraction badges", async () => {
		renderItem({
			index: { id: 7, version: 2 },
			reference: { id: 3, name: "Plant Viruses" },
			subtractions: [{ id: 5, name: "Arabidopsis thaliana", ready: true }],
		});

		expect(
			await screen.findByRole("link", { name: "Plant Viruses v2" }),
		).toHaveAttribute("href", "/refs/3/indexes/7");
		expect(
			screen.getByRole("link", { name: "Arabidopsis thaliana" }),
		).toHaveAttribute("href", "/subtractions/5");
	});

	it("gives the badges a full-width row below the analysis", async () => {
		renderItem({
			reference: { id: 3, name: "Plant Viruses" },
			index: { id: 7, version: 2 },
			workflow: "pathoscope",
		});

		const badge = await screen.findByRole("link", { name: "Plant Viruses v2" });
		const [analysisRow, badgeRow] = screen.getAllByRole("row");

		expect(analysisRow).toContainElement(
			screen.getByRole("link", { name: "Pathoscope" }),
		);
		expect(badgeRow).toContainElement(badge);
		expect(badge.closest("td")?.getBoundingClientRect().width).toBe(
			analysisRow?.getBoundingClientRect().width,
		);
	});
});
