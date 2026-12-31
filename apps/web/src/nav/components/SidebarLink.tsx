import { cn } from "@app/cn";
import { useMatchPartialPath } from "@app/useMatchPartialPath";
import Icon from "@base/Icon";
import Link from "@base/Link";
import type { LucideIcon } from "lucide-react";

type SidebarItemProps = {
	exclude?: string[];
	icon: LucideIcon;
	link: string;
	title: string;
};

const baseClassName = cn(
	"text-gray-500",
	"cursor-pointer",
	"pb-5",
	"flex flex-col items-center",
	"w-full",
	"hover:text-gray-700",
);

const activeClassName = cn(
	baseClassName,
	"text-gray-900",
	"font-medium",
	"hover:text-gray-900",
	"focus:text-gray-900",
);

function parseLinkSearch(link: string): Record<string, string> | undefined {
	const qIndex = link.indexOf("?");
	if (qIndex === -1) {
		return undefined;
	}
	return Object.fromEntries(new URLSearchParams(link.slice(qIndex)));
}

export default function SidebarLink({
	icon,
	link,
	title,
	exclude,
}: SidebarItemProps) {
	const isActive = useMatchPartialPath(link, exclude);
	const to = link.split("?")[0] ?? link;
	const search = parseLinkSearch(link);

	return (
		<Link
			// The router ignores `exclude` unless the match is exact.
			activeOptions={{ exact: !isActive }}
			aria-current={isActive ? "page" : undefined}
			to={to}
			search={search}
			className={isActive ? activeClassName : baseClassName}
		>
			<Icon icon={icon} className="text-lg" />
			<p className="block text-md my-2">{title}</p>
		</Link>
	);
}
