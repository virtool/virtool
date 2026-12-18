import Popover from "@base/Popover";
import type { AnalysisMinimal } from "@virtool/contracts";
import { CircleQuestionMark } from "lucide-react";
import { getWorkflowVersionLabel } from "../utils";

type WorkflowVersionLabelProps = {
	analysis: Pick<AnalysisMinimal, "ready" | "workflowVersion">;
};

/**
 * An analysis's finalizing workflow version, or an icon that opens an
 * explanation when the version was never recorded.
 *
 * The explanation is a popover, not a tooltip, so that it also opens on touch.
 */
export default function WorkflowVersionLabel({
	analysis,
}: WorkflowVersionLabelProps) {
	const label = getWorkflowVersionLabel(analysis);

	if (label !== null) {
		return <>{label}</>;
	}

	return (
		<Popover
			align="start"
			alignOffset={0}
			sideOffset={4}
			trigger={
				<button
					type="button"
					aria-label="Version not recorded"
					className="-ml-1 inline-flex cursor-pointer rounded p-1 align-middle text-gray-500 transition-colors hover:text-gray-900 focus-visible:outline-2 focus-visible:outline-blue-500"
				>
					<CircleQuestionMark aria-hidden="true" size={16} />
				</button>
			}
		>
			<div className="p-3 text-sm font-normal">
				<p className="mb-1 font-medium text-gray-900">Version not recorded</p>
				<p className="mb-0 text-gray-600">
					This analysis was run before workflows started reporting their
					versions to Virtool.
				</p>
			</div>
		</Popover>
	);
}
