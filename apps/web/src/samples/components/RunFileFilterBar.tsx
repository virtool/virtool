import { FilterBar, FilterChip, FilterGroup } from "@base/Filter";
import { useFetchRun } from "@runs/queries";
import { PersonRunning } from "lucide-react";

type RunFileFilterBarProps = {
	/** Shows the files of every run. */
	onClear: () => void;

	/** The id of the run the list is limited to. */
	runId: number;
};

/**
 * The filter of a list of files limited to one run
 */
export default function RunFileFilterBar({
	onClear,
	runId,
}: RunFileFilterBarProps) {
	const { data: run, isPending } = useFetchRun(runId);
	const fallback = `Run ${runId}`;

	return (
		<FilterBar className="mb-3" label="Filters">
			<FilterGroup icon={<PersonRunning size={14} />} title="Run">
				<FilterChip
					onRemove={onClear}
					removeLabel={`Remove ${run?.name ?? fallback} run filter`}
				>
					{run?.name ??
						(isPending ? (
							<span className="h-3 w-16 animate-pulse rounded-sm bg-gray-200" />
						) : (
							fallback
						))}
				</FilterChip>
			</FilterGroup>
		</FilterBar>
	);
}
