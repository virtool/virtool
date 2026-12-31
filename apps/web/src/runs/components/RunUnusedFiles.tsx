import { pluralize } from "@app/format";
import { DEFAULT_PER_PAGE } from "@app/pagination";
import EmptyValue from "@base/EmptyValue";
import Link from "@base/Link";
import { useListFiles } from "@uploads/queries";

/** The number of a run's files that no sample uses, linked to those files. */
export default function RunUnusedFiles({ runId }: { runId: number }) {
	// The same query as the first page of the list that the link opens.
	const { data, isError } = useListFiles(
		"reads",
		1,
		DEFAULT_PER_PAGE,
		undefined,
		"descending",
		runId,
	);

	if (!data) {
		return isError ? <EmptyValue>Could not load files</EmptyValue> : null;
	}

	if (data.foundCount === 0) {
		return <EmptyValue>None</EmptyValue>;
	}

	return (
		<Link search={{ run: runId }} to="/samples/files">
			{pluralize(data.foundCount, "file")}
		</Link>
	);
}
