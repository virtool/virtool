import { useCheckAdminRoleOrPermission } from "@administration/hooks";
import { pluralize } from "@app/format";
import EmptyValue from "@base/EmptyValue";
import Link from "@base/Link";
import { useInstrumentGate } from "@runs/hooks";
import type { Run } from "@virtool/contracts";

type RunUnusedFilesProps = {
	/** The number of files, or undefined until it loads */
	count: number | undefined;

	/** Whether the number failed to load */
	isError: boolean;
	run: Run;
};

/**
 * The number of a run's files that no sample uses, with a link to those files.
 * The link only offers to create samples if the user may.
 */
export default function RunUnusedFiles({
	count,
	isError,
	run,
}: RunUnusedFilesProps) {
	const { hasPermission } = useCheckAdminRoleOrPermission("create_sample");
	const { getBlockingGroups, isPending } = useInstrumentGate();
	const canCreate =
		hasPermission && getBlockingGroups(run.instrument?.serial).length === 0;

	if (count === undefined && !isError) {
		return null;
	}

	if (!count) {
		return (
			<span className="text-sm">
				<EmptyValue>
					{count === undefined ? "Could not load files" : "No unused files"}
				</EmptyValue>
			</span>
		);
	}

	return (
		<span className="flex items-center gap-4 text-sm">
			<span className="text-gray-600">{pluralize(count, "unused file")}</span>
			{!isPending && (
				<Link
					className="font-medium"
					search={{ run: run.id }}
					to="/samples/files"
				>
					{canCreate ? "Create samples" : "View files"}
				</Link>
			)}
		</span>
	);
}
