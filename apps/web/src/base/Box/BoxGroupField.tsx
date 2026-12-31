import type { ReactNode } from "react";
import BoxGroupSection from "./BoxGroupSection";

type BoxGroupFieldProps = {
	/** The value, shown on the right */
	children: ReactNode;

	/** What the value means, shown under the label */
	description?: ReactNode;
	label: string;
};

/** One labelled value in a `BoxGroup` of a record's details. */
export default function BoxGroupField({
	children,
	description,
	label,
}: BoxGroupFieldProps) {
	return (
		<BoxGroupSection className="flex items-center justify-between gap-6">
			<div>
				<span className="font-medium">{label}</span>
				{description && <p className="m-0 text-gray-500">{description}</p>}
			</div>
			<div className="text-right">{children}</div>
		</BoxGroupSection>
	);
}
