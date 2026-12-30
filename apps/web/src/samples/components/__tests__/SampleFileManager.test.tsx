import { screen, waitFor } from "@testing-library/react";
import { createFakeAccount } from "@tests/fake/account";
import { createFakeFile } from "@tests/fake/files";
import { createFakeGroupMinimal } from "@tests/fake/groups";
import { createFakePermissions } from "@tests/fake/permissions";
import { createFakeInstrument } from "@tests/fake/runs";
import { mockFindInstruments } from "@tests/server-fn/instruments";
import { mockFindUploads } from "@tests/server-fn/uploads";
import { mockGetAccount } from "@tests/server-fn/users";
import { renderWithRouter } from "@tests/setup";
import { describe, expect, it, vi } from "vitest";
import SampleFileManager from "../SampleFileManager";

describe("<SampleFileManager />", () => {
	it("offers to create a sample only from instruments the user may use", async () => {
		const header = {
			flowcell: "000000000-A1B2C",
			instrument: "M1",
			lane: 1,
			readSide: null,
			runNumber: 7,
		};
		mockGetAccount(
			createFakeAccount({
				groups: [],
				permissions: createFakePermissions({ create_sample: true }),
			}),
		);
		mockFindUploads([
			createFakeFile({ header, name: "owned.fastq.gz" }),
			createFakeFile({ name: "open.fastq.gz" }),
		]);
		mockFindInstruments([
			createFakeInstrument({
				groups: [createFakeGroupMinimal()],
				serial: "M1",
			}),
		]);

		await renderWithRouter(
			<SampleFileManager
				direction="descending"
				labels={[]}
				page={1}
				setPage={vi.fn()}
				setSort={vi.fn()}
			/>,
		);

		expect(await screen.findByText("owned.fastq.gz")).toBeInTheDocument();
		await waitFor(() =>
			expect(
				screen.getAllByRole("button", { name: "create sample" }),
			).toHaveLength(1),
		);
	});
});
