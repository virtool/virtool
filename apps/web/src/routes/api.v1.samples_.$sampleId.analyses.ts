import { handleAnalysisCreate } from "@server/analyses/rest";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/v1/samples_/$sampleId/analyses")({
	server: {
		handlers: {
			POST: ({ request, params }) =>
				handleAnalysisCreate(request, params.sampleId),
		},
	},
});
