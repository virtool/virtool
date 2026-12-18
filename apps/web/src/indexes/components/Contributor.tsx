import Badge from "@base/Badge";
import { BoxGroupSection } from "@base/Box";
import UserLabel from "@base/UserLabel";
import type { IndexContributor } from "@virtool/contracts";

type ContributorProps = IndexContributor;

/**
 * A condensed contributor item for use in a list of contributors
 */
export default function Contributor({ count, ...user }: ContributorProps) {
	return (
		<BoxGroupSection className="flex items-center">
			<UserLabel user={user} />
			<Badge className="ml-auto">
				{count} change{count === 1 ? "" : "s"}
			</Badge>
		</BoxGroupSection>
	);
}
