import { handleSampleGet } from "@server/samples/rest";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/v1/samples_/$sampleId")({
	server: {
		handlers: {
			GET: ({ request, params }) => handleSampleGet(request, params.sampleId),
		},
	},
});
