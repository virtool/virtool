import { byteSize } from "@app/format";
import { render, screen } from "@testing-library/react";
import type { UploadUsageSnapshot } from "@virtool/contracts";
import { describe, expect, it } from "vitest";
import UploadUsageChart from "../UploadUsageChart";

const snapshot: UploadUsageSnapshot = {
	keptCount: 1204,
	keptSize: 25_000_000_000,
	pendingCount: 37,
	pendingSize: 1_500_000_000,
	recordedAt: new Date("2026-09-11T12:00:00Z"),
};

function formatCount(value: number) {
	return value.toLocaleString("en-US");
}

function renderCount(snapshots: UploadUsageSnapshot[]) {
	return render(
		<div style={{ width: 600 }}>
			<UploadUsageChart
				formatTick={formatCount}
				formatValue={formatCount}
				id="count"
				keptKey="keptCount"
				noun="count"
				pendingKey="pendingCount"
				snapshots={snapshots}
				title="Uploads over 30 days"
			/>
		</div>,
	);
}

describe("<UploadUsageChart>", () => {
	it("explains when no usage history has been recorded", () => {
		renderCount([]);

		expect(
			screen.getByText(
				"Usage history will appear after the next hourly upload task.",
			),
		).toBeVisible();
	});

	it("draws one snapshot with the latest counts", async () => {
		renderCount([snapshot]);

		expect(
			await screen.findByRole("img", {
				name: "Upload count. Latest values are 1,204 kept and 37 pending deletion.",
			}),
		).toBeVisible();
		expect(screen.getByText("1,204 kept · 37 pending deletion")).toBeVisible();
		expect(screen.getByText("Kept")).toBeVisible();
		expect(screen.getByText("Pending deletion")).toBeVisible();
	});

	it("shows the latest sizes", async () => {
		render(
			<div style={{ width: 600 }}>
				<UploadUsageChart
					formatTick={(value) => byteSize(value)}
					formatValue={(value) => byteSize(value, true)}
					id="size"
					keptKey="keptSize"
					noun="size"
					pendingKey="pendingSize"
					snapshots={[
						{ ...snapshot, recordedAt: new Date("2026-09-11T11:00:00Z") },
						snapshot,
					]}
					title="Upload size over 30 days"
				/>
			</div>,
		);

		expect(
			await screen.findByRole("img", {
				name: "Upload size. Latest values are 25.0 GB kept and 1.5 GB pending deletion.",
			}),
		).toBeVisible();
		expect(
			screen.getByText("25.0 GB kept · 1.5 GB pending deletion"),
		).toBeVisible();
		expect(
			screen.getByRole("heading", { name: "Upload size over 30 days" }),
		).toBeVisible();
	});
});
