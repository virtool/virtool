import ListFilterNotice from "@base/ListFilterNotice";
import { useFetchInstruments } from "@runs/queries";

type InstrumentRunFilterProps = {
	instrumentId: number;
	onClear: () => void;
};

/** Says which instrument a list of runs is limited to. */
export default function InstrumentRunFilter({
	instrumentId,
	onClear,
}: InstrumentRunFilterProps) {
	const { data: instruments } = useFetchInstruments();

	function getMessage(): string {
		if (!instruments) {
			return "Showing only runs from one instrument";
		}

		const instrument = instruments.find((item) => item.id === instrumentId);

		return instrument
			? `Showing only runs from ${instrument.name}`
			: "This instrument doesn't exist.";
	}

	return (
		<ListFilterNotice clearLabel="Show all runs" onClear={onClear}>
			{getMessage()}
		</ListFilterNotice>
	);
}
