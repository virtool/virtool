import { toGcContent } from "@app/format";
import { BoxGroup, BoxGroupTable } from "@base/Box";
import { ContainerNarrow, ContainerSide } from "@base/Container";
import EmptyValue from "@base/EmptyValue";
import Link from "@base/Link";
import SectionHeader from "@base/SectionHeader";
import JobItem from "@jobs/components/JobItem";
import { useFetchJob } from "@jobs/queries";
import { useSuspenseSample } from "@samples/queries";
import { getLibraryTypeDisplayName } from "@samples/utils";
/**
 * The general view in sample details
 */
import { getRouteApi } from "@tanstack/react-router";
import type { Label } from "@virtool/contracts";
import SampleFileSizeWarning from "./SampleFileSizeWarning";
import SampleNotes from "./SampleNotes";
import Sidebar from "./Sidebar";

const routeApi = getRouteApi("/_authenticated/samples/$sampleId");

const readCountFormatter = new Intl.NumberFormat("en-US", {
	notation: "compact",
	minimumFractionDigits: 1,
	maximumFractionDigits: 1,
});

type SampleDetailGeneralProps = {
	labels: Label[];
};

export default function SampleDetailGeneral({
	labels,
}: SampleDetailGeneralProps) {
	const sampleId = Number(routeApi.useParams().sampleId);
	const { data } = useSuspenseSample(sampleId);
	const { data: job } = useFetchJob(data.job?.id ?? Number.NaN, data.job);

	const { quality } = data;

	return (
		<div className="flex items-stretch">
			<ContainerNarrow>
				{!data.ready && job && (
					<BoxGroup>
						<JobItem
							id={job.id}
							workflow={job.workflow}
							state={job.state}
							progress={job.progress}
							createdAt={job.createdAt}
							user={data.user}
						/>
					</BoxGroup>
				)}
				<SampleFileSizeWarning sampleId={sampleId} reads={data.reads} />
				<section>
					<SectionHeader>
						<h2>Metadata</h2>
						<p>Information about where the sample came from.</p>
					</SectionHeader>
					<BoxGroup>
						<BoxGroupTable>
							<caption className="sr-only">Sample metadata</caption>
							<tbody>
								<tr>
									<th scope="row">Host</th>
									<td>{data.host}</td>
								</tr>
								<tr>
									<th scope="row">Isolate</th>
									<td>{data.isolate}</td>
								</tr>
								<tr>
									<th scope="row">Locale</th>
									<td>{data.locale}</td>
								</tr>
								<tr>
									<th scope="row">Run</th>
									<td>
										{data.run ? (
											<Link
												to="/runs/$runId"
												params={{ runId: String(data.run.id) }}
											>
												{data.run.name}
											</Link>
										) : (
											<EmptyValue>Not detected</EmptyValue>
										)}
									</td>
								</tr>
							</tbody>
						</BoxGroupTable>
					</BoxGroup>
				</section>

				{data.ready && quality && (
					<section>
						<SectionHeader>
							<h2>Library</h2>
							<p>Information about the sequencing reads in this sample.</p>
						</SectionHeader>
						<BoxGroup>
							<BoxGroupTable>
								<caption className="sr-only">Sample library</caption>
								<tbody>
									<tr>
										<th scope="row">Encoding</th>
										<td>{quality.encoding}</td>
									</tr>
									<tr>
										<th scope="row">Read Count</th>
										<td>{readCountFormatter.format(quality.count)}</td>
									</tr>
									<tr>
										<th scope="row">Library Type</th>
										<td>{getLibraryTypeDisplayName(data.libraryType)}</td>
									</tr>
									<tr>
										<th scope="row">Length Range</th>
										<td>{quality.length.join(" - ")}</td>
									</tr>
									<tr>
										<th scope="row">GC Content</th>
										<td>{toGcContent(quality.gc / 100)}</td>
									</tr>
									<tr>
										<th scope="row">Paired</th>
										<td>{data.paired ? "Yes" : "No"}</td>
									</tr>
								</tbody>
							</BoxGroupTable>
						</BoxGroup>
					</section>
				)}

				{data.ready && (
					<section>
						<SectionHeader>
							<h2>Notes</h2>
							<p>Additional notes about the sample.</p>
						</SectionHeader>
						<BoxGroup>
							<SampleNotes notes={data.notes} />
						</BoxGroup>
					</section>
				)}
			</ContainerNarrow>

			<ContainerSide className="pl-4">
				<Sidebar
					labels={labels}
					sampleId={data.id}
					sampleLabels={data.labels}
					defaultSubtractions={data.subtractions}
				/>
			</ContainerSide>
		</div>
	);
}
