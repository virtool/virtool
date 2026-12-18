import { useSuspenseUploadUsage } from "@administration/queries";
import { byteSize } from "@app/format";
import { BoxGroup, BoxGroupSection } from "@base/Box";
import SectionHeader from "@base/SectionHeader";
import MaxUploadSize from "./MaxUploadSize";
import UploadSweep from "./UploadSweep";
import UploadUsageChart from "./UploadUsageChart";

function formatCount(value: number) {
	return value.toLocaleString("en-US");
}

function formatSize(value: number) {
	return byteSize(value, true);
}

/** The administration page for the instance's upload settings. */
export default function Uploads() {
	const { data: usage } = useSuspenseUploadUsage();

	return (
		<section className="flex flex-col gap-4">
			<SectionHeader className="mb-0">
				<h2>Uploads</h2>
			</SectionHeader>
			<section>
				<SectionHeader level={3}>
					<h3>Usage</h3>
				</SectionHeader>
				<BoxGroup>
					<BoxGroupSection>
						<UploadUsageChart
							formatTick={formatCount}
							formatValue={formatCount}
							id="upload-count-usage"
							keptKey="keptCount"
							noun="count"
							pendingKey="pendingCount"
							snapshots={usage}
							title="Uploads over 30 days"
						/>
					</BoxGroupSection>
					<BoxGroupSection>
						<UploadUsageChart
							formatTick={formatSize}
							formatValue={formatSize}
							id="upload-size-usage"
							keptKey="keptSize"
							noun="size"
							pendingKey="pendingSize"
							snapshots={usage}
							title="Upload size over 30 days"
						/>
					</BoxGroupSection>
				</BoxGroup>
			</section>
			<MaxUploadSize />
			<UploadSweep />
		</section>
	);
}
