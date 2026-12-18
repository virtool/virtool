import { cn } from "@app/cn";
import { InitialIcon, UserAvatar } from "@base/Icon";
import Logo from "@base/Logo";
import type { UserNested } from "@virtool/contracts";
import { Bot } from "lucide-react";

type UserLabelProps = {
	className?: string;

	/** The principal the label names */
	user: UserNested;
};

/** The icon that stands for a principal, by its kind. */
function PrincipalIcon({ user }: { user: UserNested }) {
	if (user.kind === "service") {
		return <InitialIcon icon={Bot} label="Service" size="md" />;
	}

	return (
		<span aria-hidden className="inline-flex shrink-0">
			{user.kind === "system" ? (
				<Logo className="m-0 text-virtool" height={20} />
			) : (
				<UserAvatar size="md" username={user.username} />
			)}
		</span>
	);
}

/**
 * A principal's username beside their initial icon, for a list or table cell
 * that names an account, or for an attribution.
 *
 * A `system` principal shows the Virtool logo and a `service` principal shows a
 * bot. The `unknown` principal stands for lost attribution, so it shows as
 * "Unknown user" with no icon instead of its username.
 *
 * The avatar and the logo are decorative, because the username beside them says
 * the same. The bot is labelled, because only it tells that the principal is a
 * service.
 */
export default function UserLabel({ className, user }: UserLabelProps) {
	if (user.kind === "unknown") {
		return (
			<span className={cn("italic text-gray-500", className)}>
				Unknown user
			</span>
		);
	}

	return (
		<span
			className={cn("inline-flex items-center gap-2 align-middle", className)}
		>
			<PrincipalIcon user={user} />
			{user.username}
		</span>
	);
}
