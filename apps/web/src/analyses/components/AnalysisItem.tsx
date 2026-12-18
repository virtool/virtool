import { getWorkflowDisplayName } from "@app/utils";
import DeleteDialog from "@base/DeleteDialog";
import { IconButton } from "@base/Icon";
import Link from "@base/Link";
import ProgressCircle from "@base/ProgressCircle";
import { TableActionsCell } from "@base/Table";
import Time from "@base/Time";
import UserLabel from "@base/UserLabel";
import { useFetchJob } from "@jobs/queries";
import { useCheckCanEditSample } from "@samples/hooks";
import type { AnalysisMinimal } from "@virtool/contracts";
import { Library, Sprout, Trash } from "lucide-react";
import { useDeleteAnalysis } from "../queries";
import { checkCanRemoveAnalysis, checkSupportedWorkflow } from "../utils";
import AnalysisBadge from "./AnalysisBadge";
import WorkflowVersionLabel from "./WorkflowVersionLabel";

/** The columns shown below the `2xl` breakpoint, which the badge row spans. */
const NARROW_COLUMN_COUNT = 5;

type AnalysisItemProps = {
	analysis: AnalysisMinimal;
};

/**
 * One analysis in the table of a sample's analyses.
 *
 * Below the `2xl` breakpoint, a second row holds the reference and subtraction
 * badges. The two rows read as one, so the first has no rule under it. That
 * second row stays in the DOM on wide screens, so the first row of the final
 * analysis is never the last child and must drop its own rule.
 */
export default function AnalysisItem({ analysis }: AnalysisItemProps) {
	const {
		id,
		workflow,
		ready,
		user,
		reference,
		index,
		subtractions,
		createdAt,
	} = analysis;
	const { hasPermission: canModify } = useCheckCanEditSample(
		analysis.sample.id,
	);
	const mutation = useDeleteAnalysis();

	const { data: job } = useFetchJob(
		analysis.job?.id ?? Number.NaN,
		analysis.job ?? undefined,
	);

	const canDelete = checkCanRemoveAnalysis(analysis, job);

	const workflowName = getWorkflowDisplayName(workflow);
	const sampleName = analysis.sample.name;

	return (
		<>
			<tr className="max-2xl:border-b-0! 2xl:nth-last-2:border-b-0! max-2xl:[&>td]:pb-1!">
				<td className="font-medium">
					{checkSupportedWorkflow(workflow) ? (
						<Link
							to="/samples/$sampleId/analyses/$analysisId"
							params={{
								sampleId: String(analysis.sample.id),
								analysisId: String(id),
							}}
						>
							{workflowName}
						</Link>
					) : (
						<>
							{workflowName}
							<span className="block text-gray-500 text-sm font-normal">
								Workflow unavailable
							</span>
						</>
					)}
				</td>
				<td className="text-gray-600 text-sm">
					<WorkflowVersionLabel analysis={analysis} />
				</td>
				<td className="hidden 2xl:table-cell">
					<Link to="/refs/$refId" params={{ refId: String(reference.id) }}>
						{reference.name}
					</Link>
					{"\u00a0/ "}
					<Link
						to="/refs/$refId/indexes/$indexId"
						params={{
							refId: String(reference.id),
							indexId: String(index.id),
						}}
					>
						Index{"\u00a0"}
						{index.version}
					</Link>
				</td>
				<td className="hidden 2xl:table-cell">
					{subtractions.map((subtraction, subtractionIndex) => (
						<span key={subtraction.id}>
							{subtractionIndex > 0 && ", "}
							<Link
								to="/subtractions/$subtractionId"
								params={{ subtractionId: String(subtraction.id) }}
							>
								{subtraction.name}
							</Link>
						</span>
					))}
				</td>
				<td>
					<UserLabel user={user} />
				</td>
				<td className="whitespace-nowrap">
					<Time time={createdAt} />
				</td>
				<TableActionsCell>
					{!ready && (
						<span className="flex size-10 items-center justify-center">
							<ProgressCircle
								progress={job?.progress ?? 0}
								state={job?.state ?? "pending"}
							/>
						</span>
					)}
					{canDelete && canModify && (
						<DeleteDialog
							name={workflowName}
							noun="Analysis"
							message={
								<>
									Are you sure you want to delete the{" "}
									<strong>{workflowName}</strong> analysis
									{sampleName && (
										<>
											{" "}
											of <strong>{sampleName}</strong>
										</>
									)}
									? You can't undo this action.
								</>
							}
							onConfirm={() => mutation.mutateAsync({ analysisId: id })}
							trigger={
								<IconButton IconComponent={Trash} color="red" tip="Delete" />
							}
						/>
					)}
				</TableActionsCell>
			</tr>
			<tr className="2xl:hidden">
				<td className="pt-0! pb-4!" colSpan={NARROW_COLUMN_COUNT}>
					<div className="flex flex-wrap items-center gap-1">
						<AnalysisBadge
							to="/refs/$refId/indexes/$indexId"
							params={{
								refId: String(reference.id),
								indexId: String(index.id),
							}}
							icon={Library}
						>
							{reference.name} v{index.version}
						</AnalysisBadge>
						{subtractions.map((subtraction) => (
							<AnalysisBadge
								key={subtraction.id}
								to="/subtractions/$subtractionId"
								params={{ subtractionId: String(subtraction.id) }}
								icon={Sprout}
							>
								{subtraction.name}
							</AnalysisBadge>
						))}
					</div>
				</td>
			</tr>
		</>
	);
}
