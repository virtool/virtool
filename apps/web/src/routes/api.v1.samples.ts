import { handleSampleCreate, handleSamplesFind } from "@server/samples/rest";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/v1/samples")({
	server: {
		handlers: {
			GET: ({ request }) => handleSamplesFind(request),
			POST: ({ request }) => handleSampleCreate(request),
		},
	},
});
