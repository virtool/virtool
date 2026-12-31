import { DEFAULT_PER_PAGE } from "@app/pagination";
import { BoxGroup, BoxGroupTable } from "@base/Box";
import EmptyValue from "@base/EmptyValue";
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
import InstrumentRunFilter from "./InstrumentRunFilter";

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
			<td>
				{run.technician ? (
					<UserLabel user={run.technician} />
				) : (
					<EmptyValue>None</EmptyValue>
				)}
			</td>
			<td>{getRunOriginDisplayName(run.origin)}</td>
			<td className="whitespace-nowrap">
				<Time time={run.firstSeenAt} />
			</td>
		</tr>
	);
}

type RunListProps = {
	/** Limits the list to the runs on one instrument */
	instrumentId?: number;
	page: number;
	setSearch: (
		next: { instrument?: number; page?: number; term?: string },
		options?: { replace?: boolean },
	) => void;
	term: string;
};

/** A searchable, paginated table of sequencing runs. */
export default function RunList({
	instrumentId,
	page,
	setSearch,
	term,
}: RunListProps) {
	const { data } = useSuspenseRuns(page, DEFAULT_PER_PAGE, term, instrumentId);
	const isFiltered = Boolean(term) || instrumentId !== undefined;

	function getEmptyDescription(): string {
		if (term) {
			return "No runs match the current search.";
		}

		return isFiltered
			? "There are no runs from this instrument."
			: "Runs show here when you upload Illumina read files.";
	}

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
				placeholder="Name, flowcell, or instrument"
				value={term}
			/>

			{instrumentId !== undefined && (
				<InstrumentRunFilter
					instrumentId={instrumentId}
					onClear={() => setSearch({ instrument: undefined, page: 1 })}
				/>
			)}

			{data.items.length === 0 ? (
				<ListEmpty
					description={getEmptyDescription()}
					icon={isFiltered ? SearchX : Dna}
					title={isFiltered ? "No matching runs" : "No runs"}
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
