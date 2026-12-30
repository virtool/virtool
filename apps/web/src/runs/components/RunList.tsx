import { DEFAULT_PER_PAGE } from "@app/pagination";
import { BoxGroup, BoxGroupTable } from "@base/Box";
import Link from "@base/Link";
import ListEmpty from "@base/ListEmpty";
import Pagination from "@base/Pagination";
import SearchToolbar from "@base/SearchToolbar";
import { TableHead } from "@base/Table";
import Time from "@base/Time";
import UserLabel from "@base/UserLabel";
import { ViewHeader, ViewHeaderTitle, ViewHeaderTitleBadge } from "@base/View";
import { useSuspenseRuns } from "@runs/queries";
import { getRunOriginDisplayName } from "@runs/utils";
import type { RunMinimal } from "@virtool/contracts";
import { Dna, SearchX } from "lucide-react";

function RunItem({ run }: { run: RunMinimal }) {
	return (
		<tr>
			<td className="break-all font-medium">
				<Link params={{ runId: String(run.id) }} to="/runs/$runId">
					{run.name}
				</Link>
			</td>
			<td>{run.instrument?.name}</td>
			<td>{run.runNumber}</td>
			<td>{run.flowcell}</td>
			<td>{run.technician && <UserLabel user={run.technician} />}</td>
			<td>{getRunOriginDisplayName(run.origin)}</td>
			<td className="whitespace-nowrap">
				<Time time={run.firstSeenAt} />
			</td>
		</tr>
	);
}

type RunListProps = {
	page: number;
	setSearch: (
		next: { page?: number; term?: string },
		options?: { replace?: boolean },
	) => void;
	term: string;
};

/** A searchable, paginated table of sequencing runs. */
export default function RunList({ page, setSearch, term }: RunListProps) {
	const { data } = useSuspenseRuns(page, DEFAULT_PER_PAGE, term);

	return (
		<>
			<ViewHeader title="Runs">
				<ViewHeaderTitle>
					Runs <ViewHeaderTitleBadge>{data.totalCount}</ViewHeaderTitleBadge>
				</ViewHeaderTitle>
			</ViewHeader>

			<SearchToolbar
				aria-label="Search runs"
				onChange={(term) => setSearch({ page: 1, term }, { replace: true })}
				placeholder="Name or flowcell"
				value={term}
			/>

			{data.items.length === 0 ? (
				<ListEmpty
					description={
						term
							? "No runs match the current search."
							: "Runs show here when you upload Illumina read files."
					}
					icon={term ? SearchX : Dna}
					title={term ? "No matching runs" : "No runs"}
				/>
			) : (
				<Pagination
					currentPage={page}
					onPageChange={(page) => setSearch({ page })}
					pageCount={data.pageCount}
					storedPage={data.page}
				>
					<BoxGroup>
						<BoxGroupTable variant="data">
							<caption className="sr-only">Runs</caption>
							<TableHead>
								<th scope="col">Name</th>
								<th scope="col">Instrument</th>
								<th scope="col">Run Number</th>
								<th scope="col">Flowcell</th>
								<th scope="col">Technician</th>
								<th scope="col">Origin</th>
								<th scope="col">First Seen</th>
							</TableHead>
							<tbody>
								{data.items.map((run) => (
									<RunItem key={run.id} run={run} />
								))}
							</tbody>
						</BoxGroupTable>
					</BoxGroup>
				</Pagination>
			)}
		</>
	);
}
