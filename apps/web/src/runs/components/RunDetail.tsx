import { BoxGroup, BoxGroupField } from "@base/Box";
import Button from "@base/Button";
import EmptyValue from "@base/EmptyValue";
import Link from "@base/Link";
import UserLabel from "@base/UserLabel";
import {
	ViewHeader,
	ViewHeaderAttribution,
	ViewHeaderIcons,
	ViewHeaderTitle,
} from "@base/View";
import { useInstrumentGate } from "@runs/hooks";
import { useClaimRun, useSuspenseRun } from "@runs/queries";
import { getGroupNames } from "@runs/utils";
import type { Run } from "@virtool/contracts";
import EditRun from "./EditRun";
import RunSamples from "./RunSamples";
import RunUnusedFiles from "./RunUnusedFiles";

/**
 * The technician of a run. A run with none has a button that makes the user its
 * technician, or the reason that the user may not claim it.
 */
function RunTechnician({ run }: { run: Run }) {
	const { getBlockingGroups, isPending } = useInstrumentGate();
	const mutation = useClaimRun(run.id);
	const blockingGroups = getBlockingGroups(run.instrument?.serial);
	const isBlocked = blockingGroups.length > 0;

	return (
		<BoxGroupField
			description={
				!run.technician && isBlocked
					? `Only members of ${getGroupNames(blockingGroups)} can claim this run`
					: "Person who operated the run"
			}
			label="Technician"
		>
			{run.technician ? (
				<UserLabel user={run.technician} />
			) : (
				<span className="flex items-center gap-3">
					<EmptyValue>None</EmptyValue>
					{!isPending && !isBlocked && (
						<Button
							disabled={mutation.isPending}
							onClick={() => mutation.mutate()}
							size="small"
						>
							Claim
						</Button>
					)}
				</span>
			)}
		</BoxGroupField>
	);
}

type RunDetailProps = {
	/** The page of the run's samples */
	page: number;
	runId: number;
	setPage: (page: number) => void;
};

/** A sequencing run and the samples made from it. */
export default function RunDetail({ page, runId, setPage }: RunDetailProps) {
	const { data: run } = useSuspenseRun(runId);

	return (
		<>
			<ViewHeader title={run.name}>
				<ViewHeaderTitle className="break-all">
					{run.name}
					<ViewHeaderIcons>
						<EditRun run={run} />
					</ViewHeaderIcons>
				</ViewHeaderTitle>
				{run.origin === "detected" ? (
					<ViewHeaderAttribution
						time={run.firstSeenAt}
						user={run.user}
						verb="uploaded a file from this run, first seen"
					/>
				) : (
					<ViewHeaderAttribution time={run.createdAt} user={run.user} />
				)}
			</ViewHeader>

			<BoxGroup>
				<BoxGroupField
					description="Sequencer that produced the run"
					label="Instrument"
				>
					{run.instrument && (
						<Link search={{ instrument: [run.instrument.id] }} to="/runs">
							{run.instrument.name}
						</Link>
					)}
				</BoxGroupField>
				<BoxGroupField
					description="Number that the instrument gave the run"
					label="Run Number"
				>
					{run.runNumber}
				</BoxGroupField>
				<BoxGroupField
					description="Identifier of the flowcell used for the run"
					label="Flowcell"
				>
					{run.flowcell}
				</BoxGroupField>
				<RunTechnician run={run} />
				<BoxGroupField
					description="Uploaded files that no sample uses yet"
					label="Unused Files"
				>
					<RunUnusedFiles runId={run.id} />
				</BoxGroupField>
			</BoxGroup>

			<RunSamples page={page} runId={run.id} setPage={setPage} />
		</>
	);
}
