import { pluralize } from "@app/format";
import { BoxGroup, BoxGroupTable } from "@base/Box";
import EmptyValue from "@base/EmptyValue";
import Label from "@base/Label";
import Link from "@base/Link";
import ListEmpty from "@base/ListEmpty";
import { TableActionsCell, TableActionsHead, TableHead } from "@base/Table";
import { ViewHeader, ViewHeaderTitle, ViewHeaderTitleBadge } from "@base/View";
import { useSuspenseInstruments } from "@runs/queries";
import { Microscope } from "lucide-react";
import EditInstrument from "./EditInstrument";

/** A table of the instruments that Virtool found in uploaded read files. */
export default function InstrumentList() {
	const { data: instruments } = useSuspenseInstruments();

	return (
		<>
			<ViewHeader title="Instruments">
				<ViewHeaderTitle>
					Instruments{" "}
					<ViewHeaderTitleBadge>{instruments.length}</ViewHeaderTitleBadge>
				</ViewHeaderTitle>
			</ViewHeader>

			{instruments.length === 0 ? (
				<ListEmpty
					description="Instruments show here when you upload Illumina read files."
					icon={Microscope}
					title="No instruments"
				/>
			) : (
				<BoxGroup>
					<BoxGroupTable variant="data">
						<caption className="sr-only">Instruments</caption>
						<TableHead>
							<th scope="col">Name</th>
							<th scope="col">Serial</th>
							<th scope="col">Model</th>
							<th scope="col">Owning Groups</th>
							<th scope="col">Runs</th>
							<TableActionsHead />
						</TableHead>
						<tbody>
							{instruments.map((instrument) => (
								<tr key={instrument.id}>
									<td className="font-medium">{instrument.name}</td>
									<td>{instrument.serial}</td>
									<td>
										{instrument.model || <EmptyValue>Unknown</EmptyValue>}
									</td>
									<td>
										{instrument.groups.length > 0 ? (
											<div className="flex flex-wrap gap-2">
												{instrument.groups.map((group) => (
													<Label key={group.id}>{group.name}</Label>
												))}
											</div>
										) : (
											<EmptyValue>None</EmptyValue>
										)}
									</td>
									<td>
										{instrument.runCount > 0 ? (
											<Link
												aria-label={`${pluralize(instrument.runCount, "run")} from ${instrument.name}`}
												search={{ instrument: [instrument.id] }}
												to="/runs"
											>
												{instrument.runCount}
											</Link>
										) : (
											0
										)}
									</td>
									<TableActionsCell>
										<EditInstrument instrument={instrument} />
									</TableActionsCell>
								</tr>
							))}
						</tbody>
					</BoxGroupTable>
				</BoxGroup>
			)}
		</>
	);
}
