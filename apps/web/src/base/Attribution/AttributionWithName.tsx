import UserLabel from "@base/UserLabel";
import type { UserNested } from "@virtool/contracts";
import { capitalize } from "es-toolkit";

type AttributionWithNameProps = {
	className?: string;
	user: UserNested;
	verb?: string;
};

export default function AttributionWithName({
	className = "",
	user,
	verb = "created",
}: AttributionWithNameProps) {
	return (
		<span className={`inline-flex items-center gap-1.5 ${className}`}>
			{capitalize(verb)} by <UserLabel user={user} />
		</span>
	);
}
