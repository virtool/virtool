import { pluralize } from "@app/format";
import { DEFAULT_PER_PAGE } from "@app/pagination";
import { BoxGroup, BoxGroupTable } from "@base/Box";
import Link from "@base/Link";
import ListEmpty from "@base/ListEmpty";
import ListHeader from "@base/ListHeader";
import LoadingPlaceholder from "@base/LoadingPlaceholder";
import Pagination from "@base/Pagination";
import QueryError from "@base/QueryError";
import SectionHeader from "@base/SectionHeader";
import { TableHead } from "@base/Table";
import Time from "@base/Time";
import UserLabel from "@base/UserLabel";
import { useListRunSamples } from "@runs/queries";
import SampleLabel from "@samples/components/Label/SampleLabel";
import SampleLibraryTypeLabel from "@samples/components/Label/SampleLibraryTypeLabel";
import WorkflowTags from "@samples/components/WorkflowTags";
import { useListFiles } from "@uploads/queries";
import type { Run } from "@virtool/contracts";
import { FlaskConical } from "lucide-react";
import RunUnusedFiles from "./RunUnusedFiles";

type RunSamplesProps = {
	page: number;
	run: Run;
	setPage: (page: number) => void;
};

/**
 * The samples made from a run that the user may read, how many they may not, and
 * how many of the run's files no sample uses.
 */
export default function RunSamples({ page, run, setPage }: RunSamplesProps) {
	const { data, isError, isPending } = useListRunSamples(
		run.id,
		page,
		DEFAULT_PER_PAGE,
	);

	// The same query as the first page of the list that `RunUnusedFiles` links to.
	const { data: files, isError: isFilesError } = useListFiles(
		"reads",
		1,
		DEFAULT_PER_PAGE,
		undefined,
		"descending",
		run.id,
	);

	const unusedFiles = (
		<RunUnusedFiles
			count={files?.foundCount}
			isError={isFilesError}
			run={run}
		/>
	);

	function renderSamples() {
		if (isError && !data) {
			return <QueryError noun="samples" />;
		}

		if (isPending) {
			return <LoadingPlaceholder />;
		}

		if (data.foundCount === 0) {
			return data.unreadableCount > 0 ? (
				<ListEmpty
					description={`${pluralize(data.unreadableCount, "sample is", "samples are")} hidden.`}
					icon={FlaskConical}
					title="You don't have access to this run's samples"
				>
					{unusedFiles}
				</ListEmpty>
			) : (
				<ListEmpty
					description="Samples made from this run's files show here."
					icon={FlaskConical}
					title="No samples yet"
				>
					{unusedFiles}
				</ListEmpty>
			);
		}

		const readable = pluralize(data.foundCount, "sample");

		return (
			<Pagination
				currentPage={page}
				onPageChange={setPage}
				pageCount={data.pageCount}
				storedPage={data.page}
			>
				<BoxGroup>
					<ListHeader
						label={
							data.unreadableCount > 0
								? `${readable} · ${data.unreadableCount} hidden from you`
								: readable
						}
					>
						{unusedFiles}
					</ListHeader>
					<BoxGroupTable variant="data">
						<caption className="sr-only">Samples</caption>
						<TableHead>
							<th scope="col">Name</th>
							<th scope="col">Library Type</th>
							<th scope="col">Labels</th>
							<th scope="col">Workflows</th>
							<th scope="col">Created</th>
							<th scope="col">User</th>
						</TableHead>
						<tbody>
							{data.items.map((sample) => (
								<tr key={sample.id}>
									<td className="min-w-32! break-words font-medium">
										<Link
											params={{ sampleId: String(sample.id) }}
											to="/samples/$sampleId"
										>
											{sample.name}
										</Link>
									</td>
									<td className="whitespace-nowrap">
										<SampleLibraryTypeLabel libraryType={sample.libraryType} />
									</td>
									<td>
										<span className="flex flex-wrap gap-1">
											{sample.labels.map((label) => (
												<SampleLabel {...label} key={label.id} size="sm" />
											))}
										</span>
									</td>
									<td>
										{sample.ready && (
											<WorkflowTags
												id={sample.id}
												workflows={sample.workflows}
											/>
										)}
									</td>
									<td className="whitespace-nowrap">
										<Time time={sample.createdAt} />
									</td>
									<td>
										<UserLabel user={sample.user} />
									</td>
								</tr>
							))}
						</tbody>
					</BoxGroupTable>
				</BoxGroup>
			</Pagination>
		);
	}

	return (
		<section>
			<SectionHeader>
				<h2>Samples</h2>
			</SectionHeader>
			{renderSamples()}
		</section>
	);
}
