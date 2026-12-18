import { cn } from "@app/cn";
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
		<span
			className={cn("inline-flex items-center gap-2 align-middle", className)}
		>
			{capitalize(verb)} by <UserLabel user={user} />
		</span>
	);
}
