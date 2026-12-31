import type { ReactNode } from "react";

/** Muted text that stands in for a missing value, such as "None". */
export default function EmptyValue({ children }: { children: ReactNode }) {
	return <span className="text-gray-500">{children}</span>;
}
