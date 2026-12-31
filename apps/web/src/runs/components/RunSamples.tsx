import { pluralize } from "@app/format";
import { DEFAULT_PER_PAGE } from "@app/pagination";
import { BoxGroup, BoxGroupTable } from "@base/Box";
import Link from "@base/Link";
import ListEmpty from "@base/ListEmpty";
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
import { FlaskConical } from "lucide-react";

type RunSamplesProps = {
	page: number;
	runId: number;
	setPage: (page: number) => void;
};

/** The samples made from a run that the user may read, and how many they may not. */
export default function RunSamples({ page, runId, setPage }: RunSamplesProps) {
	const { data, isError, isPending } = useListRunSamples(
		runId,
		page,
		DEFAULT_PER_PAGE,
	);

	function renderSamples() {
		if (isError && !data) {
			return <QueryError noun="samples" />;
		}

		if (isPending) {
			return <LoadingPlaceholder />;
		}

		const unreadable = `${pluralize(data.unreadableCount, "sample")} that you can't read`;

		if (data.foundCount === 0) {
			return data.unreadableCount > 0 ? (
				<ListEmpty
					description={`This run has ${unreadable}.`}
					icon={FlaskConical}
					title="No samples that you can read"
				/>
			) : (
				<ListEmpty
					description="Samples made from this run's files show here."
					icon={FlaskConical}
					title="No samples yet"
				/>
			);
		}

		return (
			<Pagination
				currentPage={page}
				onPageChange={setPage}
				pageCount={data.pageCount}
				storedPage={data.page}
			>
				<BoxGroup>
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
				{data.unreadableCount > 0 && (
					<p className="-mt-3 mb-6 text-gray-600 text-sm">{unreadable}</p>
				)}
			</Pagination>
		);
	}

	return (
		<section>
			<SectionHeader>
				<h2>Samples</h2>
				<p>Samples created from the files of this run.</p>
			</SectionHeader>
			{renderSamples()}
		</section>
	);
}
