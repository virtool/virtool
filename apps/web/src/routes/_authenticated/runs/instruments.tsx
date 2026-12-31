import InstrumentList from "@runs/components/InstrumentList";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/_authenticated/runs/instruments")({
	loader: async ({ context: { queryClient } }) => {
		const { instrumentsQueryOptions } = await import("@runs/queries");
		await queryClient.ensureQueryData(instrumentsQueryOptions());
	},
	component: InstrumentList,
});
