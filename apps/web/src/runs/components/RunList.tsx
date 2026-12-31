import { pluralize } from "@app/format";
import { DEFAULT_PER_PAGE } from "@app/pagination";
import { BoxGroup, BoxGroupTable } from "@base/Box";
import Button from "@base/Button";
import EmptyValue from "@base/EmptyValue";
import Link from "@base/Link";
import ListEmpty from "@base/ListEmpty";
import ListHeader from "@base/ListHeader";
import Pagination from "@base/Pagination";
import SearchToolbar from "@base/SearchToolbar";
import { TableHead } from "@base/Table";
import Time from "@base/Time";
import UserLabel from "@base/UserLabel";
import { ViewHeader, ViewHeaderTitle } from "@base/View";
import { useSuspenseRuns } from "@runs/queries";
import type { RunMinimal } from "@virtool/contracts";
import { xor } from "es-toolkit";
import { PersonRunning, SearchX } from "lucide-react";
import { useState } from "react";
import RunsFilterBar from "./RunsFilterBar";

function RunItem({ run }: { run: RunMinimal }) {
	return (
		<tr>
			<td className="wrap-anywhere font-medium">
				<Link params={{ runId: String(run.id) }} to="/runs/$runId">
					{run.name}
				</Link>
			</td>
			<td>{run.instrument?.name}</td>
			<td>{run.flowcell}</td>
			<td>
				{run.technician ? (
					<UserLabel user={run.technician} />
				) : (
					<EmptyValue>None</EmptyValue>
				)}
			</td>
			<td className="whitespace-nowrap">
				<Time time={run.firstSeenAt} />
			</td>
		</tr>
	);
}

type RunListProps = {
	/** Limits the list to the runs on any of these instruments, if not empty */
	instrumentIds: number[];
	page: number;
	setSearch: (
		next: {
			instrument?: number[];
			page?: number;
			term?: string;
			users?: number[];
		},
		options?: { replace?: boolean },
	) => void;
	term: string;
	/** Limits the list to the runs of any of these technicians, if not empty */
	userIds: number[];
};

/** A searchable, paginated table of sequencing runs. */
export default function RunList({
	instrumentIds,
	page,
	setSearch,
	term,
	userIds,
}: RunListProps) {
	const { data } = useSuspenseRuns(
		page,
		DEFAULT_PER_PAGE,
		term,
		instrumentIds,
		userIds,
	);
	const [termReset, setTermReset] = useState<{ value: string }>();
	const isFiltered =
		Boolean(term) || instrumentIds.length > 0 || userIds.length > 0;

	function clearFilters() {
		setTermReset({ value: "" });
		setSearch({ instrument: [], page: 1, term: "", users: [] });
	}

	return (
		<>
			<ViewHeader title="Runs">
				<ViewHeaderTitle>Runs</ViewHeaderTitle>
			</ViewHeader>

			<SearchToolbar
				aria-label="Search runs"
				onChange={(term) => setSearch({ page: 1, term }, { replace: true })}
				placeholder="Name, flowcell, or instrument"
				reset={termReset}
				value={term}
			/>

			<RunsFilterBar
				onClearInstruments={() => setSearch({ instrument: [], page: 1 })}
				onClearTerm={() => {
					setTermReset({ value: "" });
					setSearch({ page: 1, term: "" });
				}}
				onClearUsers={() => setSearch({ page: 1, users: [] })}
				onToggleInstrument={(instrumentId) =>
					setSearch({
						instrument: xor(instrumentIds, [instrumentId]),
						page: 1,
					})
				}
				onToggleUser={(userId) =>
					setSearch({ page: 1, users: xor(userIds, [userId]) })
				}
				selectedInstruments={instrumentIds}
				selectedUsers={userIds}
				term={term}
			/>

			{data.items.length === 0 ? (
				<ListEmpty
					description={
						isFiltered
							? "No runs match the current search and filters."
							: "Runs show here when you upload Illumina read files."
					}
					icon={isFiltered ? SearchX : PersonRunning}
					title={isFiltered ? "No matching runs" : "No runs"}
				>
					{isFiltered && (
						<Button onClick={clearFilters} size="small">
							Clear filters
						</Button>
					)}
				</ListEmpty>
			) : (
				<Pagination
					currentPage={page}
					onPageChange={(page) => setSearch({ page })}
					pageCount={data.pageCount}
					storedPage={data.page}
				>
					<BoxGroup>
						<ListHeader label={pluralize(data.foundCount, "run")} />
						<BoxGroupTable variant="data">
							<caption className="sr-only">Runs</caption>
							<TableHead>
								<th scope="col">Name</th>
								<th scope="col">Instrument</th>
								<th scope="col">Flowcell</th>
								<th scope="col">Technician</th>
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
