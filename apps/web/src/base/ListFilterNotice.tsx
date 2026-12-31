import type { ReactNode } from "react";
import Alert from "./Alert";
import Button from "./Button";

type ListFilterNoticeProps = {
	/** What the list is limited to */
	children: ReactNode;

	/** The label of the control that removes the filter */
	clearLabel: string;
	onClear: () => void;
};

/** Says what a list is limited to, with a control to remove the filter. */
export default function ListFilterNotice({
	children,
	clearLabel,
	onClear,
}: ListFilterNoticeProps) {
	return (
		<Alert className="justify-between" level>
			<span className="break-all">{children}</span>
			<Button className="shrink-0" onClick={onClear} size="small">
				{clearLabel}
			</Button>
		</Alert>
	);
}
