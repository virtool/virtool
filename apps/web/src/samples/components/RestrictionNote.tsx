import Tooltip from "@base/Tooltip";
import { type ReactNode, useId } from "react";

type RestrictionNoteProps = {
	/** The short form, which is always visible */
	children: ReactNode;

	/** The full sentence, shown on hover and focus */
	message: string;
};

/**
 * A short remark about files that the user can't create samples from.
 *
 * It is a button only so that the keyboard can reach its tooltip. The sentence
 * is also its description, which doesn't depend on the tooltip being open.
 */
export default function RestrictionNote({
	children,
	message,
}: RestrictionNoteProps) {
	const id = useId();

	return (
		<>
			<Tooltip
				capitalize={false}
				tip={<span className="block max-w-md leading-normal">{message}</span>}
			>
				<button
					aria-describedby={id}
					className="cursor-help break-normal wrap-anywhere text-left underline decoration-dotted underline-offset-3"
					type="button"
				>
					{children}
				</button>
			</Tooltip>
			<span hidden id={id}>
				{message}
			</span>
		</>
	);
}
