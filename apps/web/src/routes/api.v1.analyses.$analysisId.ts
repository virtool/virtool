import { handleAnalysisGet } from "@server/analyses/rest";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/v1/analyses/$analysisId")({
	server: {
		handlers: {
			GET: ({ request, params }) =>
				handleAnalysisGet(request, params.analysisId),
		},
	},
});
