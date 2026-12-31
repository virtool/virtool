import Badge from "@base/Badge";
import { BoxGroup, BoxGroupField, BoxGroupSection } from "@base/Box";
import ExternalLink from "@base/ExternalLink";
import Label from "@base/Label";
import LoadingPlaceholder from "@base/LoadingPlaceholder";
import NotFound from "@base/NotFound";
import ScrollArea from "@base/ScrollArea";
import { ViewHeader, ViewHeaderTitle } from "@base/View";
import { parseHmmId } from "@hmm/id";
import { getRouteApi } from "@tanstack/react-router";
import { useFetchHmm } from "../queries";
import { HmmEntropyIndicator } from "./HmmEntropyIndicator";
import { HmmTaxonomy } from "./HmmTaxonomy";

const routeApi = getRouteApi("/_authenticated/hmms/$hmmId");

function HmmDetailView({ hmmId }: { hmmId: number }) {
	const { data, isPending, isError } = useFetchHmm(hmmId);

	if (isError) {
		return <NotFound />;
	}

	if (isPending) {
		return <LoadingPlaceholder className="mt-32" />;
	}

	const clusterMembers = data.entries.map(({ name, accession, organism }) => (
		<BoxGroupSection key={accession} className="grid grid-cols-3">
			<ExternalLink href={`http://www.ncbi.nlm.nih.gov/protein/${accession}`}>
				{accession}
			</ExternalLink>
			<span>{name}</span>
			<span>{organism}</span>
		</BoxGroupSection>
	));

	const names = data.names.map((name) => (
		<Label className="mr-1" key={name}>
			{name}
		</Label>
	));

	const title = data.names[0] ?? "";

	return (
		<div>
			<ViewHeader title={title}>
				<ViewHeaderTitle>{title}</ViewHeaderTitle>
			</ViewHeader>

			<BoxGroup>
				<BoxGroupField
					description="Unique identifier for this profile"
					label="Cluster"
				>
					{data.cluster}
				</BoxGroupField>
				<BoxGroupField
					description="Common names derived from cluster members"
					label="Names"
				>
					{names}
				</BoxGroupField>
				<BoxGroupField
					description="Number of consensus positions in the model"
					label="Length"
				>
					{data.length}
				</BoxGroupField>
				<BoxGroupField
					description="Average variability per position. Lower is more conserved."
					label="Mean Entropy"
				>
					<HmmEntropyIndicator entropy={data.meanEntropy} />
				</BoxGroupField>
			</BoxGroup>

			<section>
				<header className="mb-4">
					<h3 className="font-medium text-lg flex items-center gap-2">
						Cluster Members
						<Badge>{data.entries.length}</Badge>
					</h3>
					<p className="m-0 text-gray-600">
						Protein sequences included in this cluster.
					</p>
				</header>
				<BoxGroup>
					<div className="grid grid-cols-3 font-medium bg-gray-100 py-2 px-6 border-b border-gray-300">
						<span>Accession</span>
						<span>Name</span>
						<span>Organism</span>
					</div>
					<ScrollArea className="w-full h-72 border-none rounded-none mr-0">
						{clusterMembers}
					</ScrollArea>
				</BoxGroup>
			</section>

			<section>
				<header className="mb-4">
					<h3 className="font-medium text-lg">Taxonomy</h3>
					<p className="m-0 text-gray-600">
						Taxonomic distribution of cluster member organisms.
					</p>
				</header>
				<div className="grid grid-cols-1 md:grid-cols-2 gap-4">
					<HmmTaxonomy subtitle="Families" counts={data.families} />
					<HmmTaxonomy subtitle="Genera" counts={data.genera} />
				</div>
			</section>
		</div>
	);
}

/**
 * The HMM detailed view
 */
export default function HmmDetail() {
	const { hmmId } = routeApi.useParams();
	const id = parseHmmId(hmmId);

	if (id === null) {
		return <NotFound />;
	}

	return <HmmDetailView hmmId={id} />;
}
