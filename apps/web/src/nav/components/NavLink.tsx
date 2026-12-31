import { cn } from "@app/cn";
import { matchPartialPath } from "@app/useMatchPartialPath";
import Link from "@base/Link";
import { useLocation } from "@tanstack/react-router";
import type { ReactNode } from "react";

type NavLinkProps = {
	/** Paths outside `to` that also belong to the section the link opens. */
	activePaths?: string[];
	/** Accessible name, where the children do not read as one — e.g. the logo. */
	ariaLabel?: string;
	children: ReactNode;
	search?: Record<string, string>;
	to: string;
};

const baseClassName = cn(
	"flex",
	"focus-visible:outline-none",
	"focus-visible:ring-2",
	"focus-visible:ring-offset-2",
	"focus-visible:ring-offset-virtool",
	"focus-visible:ring-white",
	"font-medium",
	"hover:bg-black/10",
	"items-center",
	"justify-center",
	"px-3",
	"py-1",
	"rounded-md",
	"text-lg",
	"text-white",
	"transition-colors",
);

const activeClassName = cn(
	baseClassName,
	"bg-white",
	"hover:bg-white",
	"text-virtool-dark",
);

export function NavLink({
	activePaths = [],
	ariaLabel,
	children,
	search,
	to,
}: NavLinkProps) {
	const pathname = useLocation({ select: (l) => l.pathname });
	const active = [to, ...activePaths].some((path) =>
		matchPartialPath(pathname, path),
	);

	return (
		<Link
			// The router marks parent paths as current unless the match is exact.
			activeOptions={{ exact: !active }}
			aria-current={active ? "page" : undefined}
			aria-label={ariaLabel}
			className={active ? activeClassName : baseClassName}
			search={search}
			to={to}
		>
			{children}
		</Link>
	);
}
