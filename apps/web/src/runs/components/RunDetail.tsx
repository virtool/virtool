import { BoxGroup, BoxGroupTable } from "@base/Box";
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
import { getGroupNames, getRunOriginDisplayName } from "@runs/utils";
import EditRun from "./EditRun";
import RunSamples from "./RunSamples";
import RunUnusedFiles from "./RunUnusedFiles";

/**
 * A button that makes the user the technician of a run, or the reason that the
 * user may not claim a run on the instrument.
 */
function ClaimRun({ runId, serial }: { runId: number; serial?: string }) {
	const { getBlockingGroups, isPending } = useInstrumentGate();
	const mutation = useClaimRun(runId);

	if (isPending) {
		return null;
	}

	const blockingGroups = getBlockingGroups(serial);

	if (blockingGroups.length > 0) {
		return (
			<span className="text-gray-600 text-sm">
				{`Only members of ${getGroupNames(blockingGroups)} can claim this run.`}
			</span>
		);
	}

	return (
		<Button
			disabled={mutation.isPending}
			onClick={() => mutation.mutate()}
			size="small"
		>
			Claim
		</Button>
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
				<BoxGroupTable>
					<caption className="sr-only">Run information</caption>
					<tbody>
						<tr>
							<th scope="row">Instrument</th>
							<td>
								{run.instrument && (
									<Link search={{ instrument: [run.instrument.id] }} to="/runs">
										{run.instrument.name}
									</Link>
								)}
							</td>
						</tr>
						<tr>
							<th scope="row">Run Number</th>
							<td>{run.runNumber}</td>
						</tr>
						<tr>
							<th scope="row">Flowcell</th>
							<td>{run.flowcell}</td>
						</tr>
						<tr>
							<th scope="row">Technician</th>
							<td>
								{run.technician ? (
									<UserLabel user={run.technician} />
								) : (
									<span className="flex items-center gap-3">
										<EmptyValue>None</EmptyValue>
										<ClaimRun runId={run.id} serial={run.instrument?.serial} />
									</span>
								)}
							</td>
						</tr>
						<tr>
							<th scope="row">Origin</th>
							<td>{getRunOriginDisplayName(run.origin)}</td>
						</tr>
						<tr>
							<th scope="row">Unused Files</th>
							<td>
								<RunUnusedFiles runId={run.id} />
							</td>
						</tr>
					</tbody>
				</BoxGroupTable>
			</BoxGroup>

			<RunSamples page={page} runId={run.id} setPage={setPage} />
		</>
	);
}
