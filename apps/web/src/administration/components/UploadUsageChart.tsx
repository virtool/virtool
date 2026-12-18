import { useElementSize } from "@app/hooks";
import type { UploadUsageSnapshot } from "@virtool/contracts";
import { area, line, scaleLinear, scaleUtc, utcFormat } from "d3";

const HEIGHT = 220;
const MARGIN = { bottom: 28, left: 52, right: 12, top: 12 };

type UploadUsageKey = Exclude<keyof UploadUsageSnapshot, "recordedAt">;

type UploadUsageChartProps = {
	/** Format a y-axis tick label. */
	formatTick: (value: number) => string;
	/** Format a value for the caption and the accessible label. */
	formatValue: (value: number) => string;
	/** A string that is unique on the page, used to label the figure. */
	id: string;
	/** The snapshot field for the bottom series. */
	keptKey: UploadUsageKey;
	/** What the chart measures, for the accessible label. */
	noun: string;
	/** The snapshot field for the top series. */
	pendingKey: UploadUsageKey;
	snapshots: UploadUsageSnapshot[];
	title: string;
};

/** A stacked area chart of hourly upload usage, split into kept and pending deletion. */
export default function UploadUsageChart({
	formatTick,
	formatValue,
	id,
	keptKey,
	noun,
	pendingKey,
	snapshots,
	title,
}: UploadUsageChartProps) {
	const [ref, { width }] = useElementSize<HTMLDivElement>();
	const latest = snapshots.at(-1);

	if (!latest) {
		return (
			<div className="flex min-h-56 items-center justify-center text-center text-gray-500">
				Usage history will appear after the next hourly upload task.
			</div>
		);
	}

	const firstTime = snapshots[0]?.recordedAt.getTime() ?? 0;
	const lastTime = latest.recordedAt.getTime();
	const xDomain =
		firstTime === lastTime
			? [
					new Date(firstTime - 30 * 60 * 1000),
					new Date(lastTime + 30 * 60 * 1000),
				]
			: [new Date(firstTime), new Date(lastTime)];
	const maxTotal = Math.max(
		1,
		...snapshots.map((snapshot) => snapshot[keptKey] + snapshot[pendingKey]),
	);
	const chartWidth = Math.max(width, MARGIN.left + MARGIN.right);
	const x = scaleUtc(xDomain, [MARGIN.left, chartWidth - MARGIN.right]);
	const y = scaleLinear(
		[0, maxTotal],
		[HEIGHT - MARGIN.bottom, MARGIN.top],
	).nice();
	const keptArea = area<UploadUsageSnapshot>()
		.x(({ recordedAt }) => x(recordedAt))
		.y0(y(0))
		.y1((snapshot) => y(snapshot[keptKey]));
	const pendingArea = area<UploadUsageSnapshot>()
		.x(({ recordedAt }) => x(recordedAt))
		.y0((snapshot) => y(snapshot[keptKey]))
		.y1((snapshot) => y(snapshot[keptKey] + snapshot[pendingKey]));
	const keptLine = line<UploadUsageSnapshot>()
		.x(({ recordedAt }) => x(recordedAt))
		.y((snapshot) => y(snapshot[keptKey]));
	const pendingLine = line<UploadUsageSnapshot>()
		.x(({ recordedAt }) => x(recordedAt))
		.y((snapshot) => y(snapshot[keptKey] + snapshot[pendingKey]));
	const xTicks = x.ticks(4);
	const yTicks = y.ticks(4).filter(Number.isInteger);
	const formatDate = utcFormat("%b %-d");
	const titleId = `${id}-title`;
	const latestKept = formatValue(latest[keptKey]);
	const latestPending = formatValue(latest[pendingKey]);

	return (
		<figure aria-labelledby={titleId}>
			<figcaption className="mb-3 flex items-baseline justify-between gap-3">
				<h4 className="font-medium" id={titleId}>
					{title}
				</h4>
				<span className="text-gray-600 text-sm tabular-nums">
					{latestKept} kept · {latestPending} pending deletion
				</span>
			</figcaption>
			<div className="min-h-56 w-full" ref={ref}>
				{width > 0 && (
					<svg
						aria-label={`Upload ${noun}. Latest values are ${latestKept} kept and ${latestPending} pending deletion.`}
						className="block overflow-visible"
						height={HEIGHT}
						role="img"
						width={chartWidth}
					>
						{xTicks.map((tick) => (
							<g key={tick.getTime()} transform={`translate(${x(tick)},0)`}>
								<line
									className="stroke-gray-200"
									y1={MARGIN.top}
									y2={HEIGHT - MARGIN.bottom}
								/>
								<text
									className="fill-gray-500 text-xs"
									textAnchor="middle"
									y={HEIGHT - 8}
								>
									{formatDate(tick)}
								</text>
							</g>
						))}
						{yTicks.map((tick) => (
							<g key={tick} transform={`translate(0,${y(tick)})`}>
								<line
									className="stroke-gray-200"
									x1={MARGIN.left}
									x2={chartWidth - MARGIN.right}
								/>
								<text
									className="fill-gray-500 text-xs"
									textAnchor="end"
									x={MARGIN.left - 7}
									y={4}
								>
									{formatTick(tick)}
								</text>
							</g>
						))}
						<path
							className="fill-blue-500/25"
							d={keptArea(snapshots) ?? undefined}
						/>
						<path
							className="fill-orange-500/25"
							d={pendingArea(snapshots) ?? undefined}
						/>
						{/* The kept line and dot are drawn last. Where no upload is pending,
						    the two lines meet, and the kept colour must show. */}
						<path
							className="fill-none stroke-orange-500"
							d={pendingLine(snapshots) ?? undefined}
							strokeWidth={2}
						/>
						<circle
							className="fill-orange-500"
							cx={x(latest.recordedAt)}
							cy={y(latest[keptKey] + latest[pendingKey])}
							r={3}
						/>
						<path
							className="fill-none stroke-blue-500"
							d={keptLine(snapshots) ?? undefined}
							strokeWidth={2}
						/>
						<circle
							className="fill-blue-500"
							cx={x(latest.recordedAt)}
							cy={y(latest[keptKey])}
							r={3}
						/>
					</svg>
				)}
			</div>
			<div className="mt-2 flex justify-end gap-4 text-gray-500 text-xs">
				<span className="flex items-center gap-1.5">
					<span className="inline-block size-2.5 rounded-sm bg-blue-500" />
					Kept
				</span>
				<span className="flex items-center gap-1.5">
					<span className="inline-block size-2.5 rounded-sm bg-orange-500" />
					Pending deletion
				</span>
			</div>
		</figure>
	);
}
