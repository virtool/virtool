import { cn } from "@app/cn";
import Time from "@base/Time";
import UserLabel from "@base/UserLabel";
import type { UserNested } from "@virtool/contracts";
import { capitalize } from "es-toolkit";

type AttributionProps = {
	className?: string;

	/**
	 * When the action happened, or null if the row does not record it.
	 *
	 * The timestamp columns behind these are nullable in Postgres, so absence is
	 * a real state rather than a bug — a row migrated from before the column
	 * existed has no time to show. It renders as the attribution without the
	 * trailing relative time, never as an epoch date pretending to be one.
	 */
	time: Date | null;

	user?: UserNested | null;
	verb?: string;
};

export default function Attribution({
	className = "",
	time,
	user,
	verb = "created",
}: AttributionProps) {
	return (
		<span
			className={cn("inline-flex items-center gap-1 align-middle", className)}
		>
			{user ? <UserLabel user={user} /> : null}
			<span>
				{user ? verb : capitalize(verb)}
				{time === null ? null : (
					<>
						{" "}
						<Time sentence time={time} />
					</>
				)}
			</span>
		</span>
	);
}
