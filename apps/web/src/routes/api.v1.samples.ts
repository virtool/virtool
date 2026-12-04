import { handleSampleCreate } from "@server/samples/rest";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/v1/samples")({
	server: {
		handlers: {
			POST: ({ request }) => handleSampleCreate(request),
		},
	},
});
