import { getErrorStatus } from "@app/queryErrors";
import Alert from "@base/Alert";
import Button from "@base/Button";
import Link from "@base/Link";
import { useFetchRun } from "@runs/queries";

type RunFileFilterProps = {
	onClear: () => void;
	runId: number;
};

/** Says which run a list of files is limited to, with a control to clear it. */
export default function RunFileFilter({ onClear, runId }: RunFileFilterProps) {
	const { data: run, error } = useFetchRun(runId);

	function renderMessage() {
		if (run) {
			return (
				<>
					Showing only unused files from{" "}
					<Link params={{ runId: String(runId) }} to="/runs/$runId">
						{run.name}
					</Link>
				</>
			);
		}

		return getErrorStatus(error) === 404
			? "This run doesn't exist."
			: "Showing only unused files from one run";
	}

	return (
		<Alert className="justify-between" level>
			<span className="break-all">{renderMessage()}</span>
			<Button className="shrink-0" onClick={onClear} size="small">
				Show all files
			</Button>
		</Alert>
	);
}
