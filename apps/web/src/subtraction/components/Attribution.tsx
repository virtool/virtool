import Attribution, { AttributionWithName } from "@base/Attribution";
import type { UserNested } from "@virtool/contracts";
import type { ReactElement } from "react";

type SubtractionAttributionProps = {
	/* The principal that created the subtraction */
	user: UserNested | null;
	/* The time of the subtraction */
	time?: Date | null;
};

/**
 * Formatted attribution showing creating user's username and time of creation
 */
export function SubtractionAttribution({
	user,
	time,
}: SubtractionAttributionProps): ReactElement {
	if (user) {
		if (time) {
			return <Attribution user={user} time={time} />;
		}
		return <AttributionWithName user={user} />;
	}
	return (
		<div className="top-1/2 min-h-5 text-xs italic text-gray-500">
			Creator and timestamp unavailable
		</div>
	);
}
