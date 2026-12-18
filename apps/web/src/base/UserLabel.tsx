import { cn } from "@app/cn";
import Badge from "@base/Badge";
import { UserAvatar } from "@base/Icon";
import type { UserKind, UserNested } from "@virtool/contracts";

type UserLabelProps = {
	className?: string;

	/** The principal the label names */
	user: UserNested;
};

const KIND_BADGES: Partial<Record<UserKind, string>> = {
	service: "Service",
	system: "System",
};

/**
 * A principal's username beside their initial icon, for a list or table cell
 * that names an account, or for an attribution.
 *
 * A `system` or `service` principal also gets a badge that names its kind. The
 * `unknown` principal stands for lost attribution, so it shows as "Unknown
 * user" with no icon instead of its username.
 *
 * The icon is decorative: the username it draws is already the text beside it,
 * and `UserAvatar` labels itself with it.
 */
export default function UserLabel({ className, user }: UserLabelProps) {
	if (user.kind === "unknown") {
		return (
			<span className={cn("italic text-gray-500", className)}>
				Unknown user
			</span>
		);
	}

	const badge = KIND_BADGES[user.kind];

	return (
		<span className={cn("inline-flex items-center gap-2", className)}>
			<span aria-hidden>
				<UserAvatar size="md" username={user.username} />
			</span>
			{user.username}
			{badge ? (
				<Badge color="gray" variant="soft">
					{badge}
				</Badge>
			) : null}
		</span>
	);
}
