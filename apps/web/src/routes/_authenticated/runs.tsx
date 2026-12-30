import { ContainerNarrow } from "@base/Container";
import { createFileRoute, Outlet } from "@tanstack/react-router";

export const Route = createFileRoute("/_authenticated/runs")({
	component: RunsLayout,
});

function RunsLayout() {
	return (
		<ContainerNarrow>
			<Outlet />
		</ContainerNarrow>
	);
}
