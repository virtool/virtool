import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createFakeAccount } from "@tests/fake/account";
import { createFakeFile } from "@tests/fake/files";
import { createFakeGroup } from "@tests/fake/groups";
import { createFakeLabel } from "@tests/fake/labels";
import { createFakeInstrument, createFakeRun } from "@tests/fake/runs";
import { createFakeSample, createFakeSampleMinimal } from "@tests/fake/samples";
import { createFakeUserNested } from "@tests/fake/user";
import { mockListGroups } from "@tests/server-fn/groups";
import { mockFindInstruments } from "@tests/server-fn/instruments";
import { mockFindLabels } from "@tests/server-fn/labels";
import {
	mockFindRunSamples,
	mockFindRuns,
	mockGetRun,
} from "@tests/server-fn/runs";
import { mockGetSample } from "@tests/server-fn/samples";
import { mockListSubtractionsShortlist } from "@tests/server-fn/subtractions";
import { mockFindUploads } from "@tests/server-fn/uploads";
import { mockListUsers } from "@tests/server-fn/users";
import { renderRoute } from "@tests/setup";
import { takeShot } from "@tests/shot";
import type { Run, Upload } from "@virtool/contracts";
import { beforeEach, it } from "vitest";

const bench = createFakeGroup({ name: "Bench" });
const core = createFakeGroup({ name: "Sequencing Core" });
const technician = createFakeUserNested({ username: "mwilson" });

const miseq = createFakeInstrument({
	groups: [core],
	name: "Hall MiSeq",
	runCount: 14,
	serial: "M01234",
});
const nextseq = createFakeInstrument({
	model: "NextSeq 1000/2000",
	name: "VH00567",
	runCount: 3,
	serial: "VH00567",
});

const claimed = createFakeRun({
	flowcell: "000000000-KX4T2",
	instrument: miseq,
	name: "Spring orchard survey",
	runNumber: 212,
	technician,
});
const unclaimed = createFakeRun({
	flowcell: "AAC7YTNM5",
	instrument: nextseq,
	name: "VH00567_38_AAC7YTNM5",
	runNumber: 38,
});

const account = createFakeAccount({
	administratorRole: "full",
	groups: [bench],
});

function createRunFile(name: string, run: Run): Upload {
	return createFakeFile({
		header: {
			flowcell: run.flowcell ?? "",
			instrument: run.instrument?.serial ?? "",
			lane: 1,
			readSide: null,
			runNumber: run.runNumber ?? 0,
		},
		name,
		run: { id: run.id, name: run.name },
		size: 734_003_200,
	});
}

beforeEach(() => {
	mockFindInstruments([miseq, nextseq]);
	mockFindLabels([createFakeLabel()]);
	mockFindRuns([unclaimed, claimed]);
	mockFindRunSamples(
		["Apple 12", "Apple 14", "Cherry 3"].map((name) =>
			createFakeSampleMinimal({ name }),
		),
	);
	mockListGroups([bench, core]);
	mockListSubtractionsShortlist([]);
	mockListUsers([technician]);
});

it("runs list", async () => {
	await renderRoute("/runs", { account });
	await screen.findByRole("link", { name: claimed.name });
	await takeShot();
});

it("run detail", async () => {
	mockGetRun(unclaimed);
	await renderRoute(`/runs/${unclaimed.id}`, { account });
	await screen.findByRole("button", { name: "Set me as technician" });
	await screen.findByText("Apple 12");
	await takeShot();
});

it("edit run", async () => {
	mockGetRun(claimed);
	await renderRoute(`/runs/${claimed.id}`, { account });
	await userEvent.click(await screen.findByRole("button", { name: "modify" }));
	await screen.findByRole("combobox", { name: "Technician" });
	await takeShot();
});

it("instruments", async () => {
	await renderRoute("/runs/instruments", { account });
	await screen.findByText(miseq.serial);
	await takeShot();
});

it("edit instrument", async () => {
	await renderRoute("/runs/instruments", { account });
	await userEvent.click(
		await screen.findByRole("button", { name: "Edit Hall MiSeq" }),
	);
	await screen.findByRole("combobox", { name: "Owning Groups" });
	await takeShot();
});

it("read selector", async () => {
	mockFindUploads([
		createRunFile("apple_12_R1.fastq.gz", unclaimed),
		createRunFile("apple_12_R2.fastq.gz", unclaimed),
		createRunFile("cherry_3_R1.fastq.gz", claimed),
		createRunFile("cherry_3_R2.fastq.gz", claimed),
	]);
	await renderRoute("/samples/create", { account });
	(await screen.findByText(/Only members of/)).scrollIntoView({
		block: "center",
	});
	await takeShot();
});

it("sample run", async () => {
	const sample = createFakeSample({
		job: undefined,
		name: "Apple 12",
		run: { id: claimed.id, name: claimed.name },
	});
	mockGetSample(sample);
	await renderRoute(`/samples/${sample.id}/general`, { account });
	await screen.findByRole("link", { name: claimed.name });
	await takeShot();
});
