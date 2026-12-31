import { FilterComboboxPopover } from "@base/Filter";
import QueryError from "@base/QueryError";
import type { Instrument } from "@virtool/contracts";

type InstrumentFilterPopoverProps = {
	/** The available instruments. */
	instruments?: Instrument[];

	/** Whether loading the available instruments failed. */
	isError: boolean;

	/** Whether the available instruments are loading. */
	isPending: boolean;

	/** Deselects every instrument. */
	onClear: () => void;

	/** Toggles a single instrument. */
	onToggle: (instrumentId: number) => void;

	/** The ids of the selected instruments. */
	selected: number[];
};

/**
 * A popover for selecting the instruments that runs are filtered by.
 */
export default function InstrumentFilterPopover({
	instruments,
	isError,
	isPending,
	onClear,
	onToggle,
	selected,
}: InstrumentFilterPopoverProps) {
	function renderStatus() {
		if (isError && !instruments) {
			return <QueryError noun="instruments" />;
		}

		if (isPending) {
			return "Loading instruments...";
		}

		return null;
	}

	return (
		<FilterComboboxPopover
			emptyMessage="No instruments found."
			getKey={(instrument) => instrument.id}
			getText={(instrument) => instrument.name}
			inputLabel="Filter instruments"
			items={instruments ?? []}
			listboxLabel="Instruments"
			noMatchesMessage="No instruments found."
			onClear={onClear}
			onToggle={onToggle}
			placeholder="Name"
			popoverLabel="Filter by instrument"
			selected={selected}
			status={renderStatus()}
		/>
	);
}
