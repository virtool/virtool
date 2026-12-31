import { pluralize } from "@app/format";
import Link from "@base/Link";
import type { UploadRunGroup } from "@virtool/contracts";

type RunGroupHeaderProps = {
	group: UploadRunGroup;
};

/** Names the run that the files in the table below it came from. */
export default function RunGroupHeader({ group }: RunGroupHeaderProps) {
	const { fileCount, instrument, run } = group;

	return (
		<header className="mb-2 flex items-baseline gap-3 text-gray-600 text-sm">
			<h2 className="m-0 break-all font-medium text-base">
				{run ? (
					<Link params={{ runId: String(run.id) }} to="/runs/$runId">
						{run.name}
					</Link>
				) : (
					"No run detected"
				)}
			</h2>
			{instrument && <span>{instrument.name}</span>}
			<span className="ml-auto whitespace-nowrap">
				{pluralize(fileCount, "file")}
			</span>
		</header>
	);
}
