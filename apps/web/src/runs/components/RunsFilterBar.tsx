import { FilterBar, FilterChip, FilterGroup } from "@base/Filter";
import { useFetchInstruments } from "@runs/queries";
import UserFilterGroup from "@users/components/UserFilterGroup";
import { useListUsers } from "@users/queries";
import { PcCase, Search } from "lucide-react";
import InstrumentFilterPopover from "./InstrumentFilterPopover";

type RunsFilterBarProps = {
	/** Deselects every instrument. */
	onClearInstruments: () => void;

	/** Clears the search term. */
	onClearTerm: () => void;

	/** Deselects every user. */
	onClearUsers: () => void;

	/** Toggles a single instrument. */
	onToggleInstrument: (instrumentId: number) => void;

	/** Toggles a single user. */
	onToggleUser: (userId: number) => void;

	/** The ids of the selected instruments. */
	selectedInstruments: number[];

	/** The ids of the users selected as technicians. */
	selectedUsers: number[];

	/** The active search term. */
	term: string;
};

/**
 * The filters of the runs table, each showing chips for its active filters
 */
export default function RunsFilterBar({
	onClearInstruments,
	onClearTerm,
	onClearUsers,
	onToggleInstrument,
	onToggleUser,
	selectedInstruments,
	selectedUsers,
	term,
}: RunsFilterBarProps) {
	const { data: instruments, isError, isPending } = useFetchInstruments();
	const {
		data: users,
		isError: isUsersError,
		isPending: isUsersPending,
	} = useListUsers();
	const namesById = new Map(
		instruments?.map((instrument) => [instrument.id, instrument.name]),
	);

	return (
		<FilterBar className="mb-3" label="Filters">
			{term && (
				<FilterGroup icon={<Search size={14} />} title="Search">
					<FilterChip onRemove={onClearTerm} removeLabel="Clear search term">
						{term}
					</FilterChip>
				</FilterGroup>
			)}
			<FilterGroup
				icon={<PcCase size={14} />}
				popover={
					<InstrumentFilterPopover
						instruments={instruments}
						isError={isError}
						isPending={isPending}
						onClear={onClearInstruments}
						onToggle={onToggleInstrument}
						selected={selectedInstruments}
					/>
				}
				title="Instruments"
			>
				{selectedInstruments.map((instrumentId) => {
					const name = namesById.get(instrumentId);
					const fallback = `Instrument ${instrumentId}`;

					return (
						<FilterChip
							key={instrumentId}
							onRemove={() => onToggleInstrument(instrumentId)}
							removeLabel={`Remove ${name ?? fallback} instrument filter`}
						>
							{name ??
								(isPending ? (
									<span className="h-3 w-16 animate-pulse rounded-sm bg-gray-200" />
								) : (
									fallback
								))}
						</FilterChip>
					);
				})}
			</FilterGroup>
			<UserFilterGroup
				isError={isUsersError}
				isPending={isUsersPending}
				onClear={onClearUsers}
				onToggle={onToggleUser}
				selected={selectedUsers}
				users={users}
			/>
		</FilterBar>
	);
}
