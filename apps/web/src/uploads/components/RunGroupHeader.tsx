import { pluralize } from "@app/format";
import Link from "@base/Link";
import type { UploadRunGroup } from "@virtool/contracts";
import type { ReactNode } from "react";

type RunGroupHeaderProps = {
	group: UploadRunGroup;

	/** A remark that applies to every file from the run */
	note?: ReactNode;
};

/** Names the run that the files in the table below it came from. */
export default function RunGroupHeader({ group, note }: RunGroupHeaderProps) {
	const { fileCount, instrument, run } = group;

	return (
		<header className="border-gray-300 px-6 py-3 in-[section:not(:first-child)]:border-t in-[section:not(:first-child)]:pt-6 text-gray-600 text-sm">
			<div className="flex items-baseline gap-3">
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
			</div>
			{note && <p className="m-0">{note}</p>}
		</header>
	);
}
