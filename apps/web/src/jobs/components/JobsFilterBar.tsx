import { toShortCount } from "@app/format";
import Badge from "@base/Badge";
import {
	FilterBar,
	FilterChip,
	FilterGroup,
	FilterMenuCheckboxItem,
	FilterMenuContent,
} from "@base/Filter";
import UserFilterGroup from "@users/components/UserFilterGroup";
import { useListUsers } from "@users/queries";
import type { JobCounts, JobState } from "@virtool/contracts";
import { xor } from "es-toolkit";
import { CircleDot } from "lucide-react";
import JobStateIcon from "./JobStateIcon";

const jobStates: JobState[] = [
	"pending",
	"running",
	"succeeded",
	"cancelled",
	"failed",
];

const jobStateDisplayNames: Record<JobState, string> = {
	cancelled: "Cancelled",
	failed: "Failed",
	pending: "Pending",
	running: "Running",
	succeeded: "Succeeded",
};

type JobsFilterBarProps = {
	/** The number of jobs in each state. */
	counts: JobCounts;

	/** Replaces the selected states. */
	onChangeStates: (states: JobState[]) => void;

	/** Replaces the selected users. */
	onChangeUsers: (users: number[]) => void;

	/** The selected states. */
	states: JobState[];

	/** The ids of the selected users. */
	users: number[];
};

/**
 * The filters of the jobs list, each showing chips for its active filters
 */
export default function JobsFilterBar({
	counts,
	onChangeStates,
	onChangeUsers,
	states,
	users,
}: JobsFilterBarProps) {
	const {
		data: availableUsers,
		isError: isUsersError,
		isPending: isUsersPending,
	} = useListUsers();

	return (
		<FilterBar className="mb-3" label="Filters">
			<FilterGroup
				icon={<CircleDot size={14} />}
				menu={
					<FilterMenuContent
						onClear={() => onChangeStates([])}
						showClear={states.length > 0}
					>
						{jobStates.map((state) => (
							<FilterMenuCheckboxItem
								aria-label={jobStateDisplayNames[state]}
								checked={states.includes(state)}
								key={state}
								onCheckedChange={() => onChangeStates(xor(states, [state]))}
							>
								<JobStateIcon state={state} />
								{jobStateDisplayNames[state]}
								<Badge className="ml-auto" color="gray" variant="soft">
									{toShortCount(counts[state])}
								</Badge>
							</FilterMenuCheckboxItem>
						))}
					</FilterMenuContent>
				}
				title="State"
			>
				{jobStates
					.filter((state) => states.includes(state))
					.map((state) => (
						<FilterChip
							key={state}
							onRemove={() => onChangeStates(xor(states, [state]))}
							removeLabel={`Remove ${jobStateDisplayNames[state]} state filter`}
						>
							<JobStateIcon state={state} />
							{jobStateDisplayNames[state]}
						</FilterChip>
					))}
			</FilterGroup>
			<UserFilterGroup
				isError={isUsersError}
				isPending={isUsersPending}
				onClear={() => onChangeUsers([])}
				onToggle={(userId) => onChangeUsers(xor(users, [userId]))}
				selected={users}
				users={availableUsers}
			/>
		</FilterBar>
	);
}
