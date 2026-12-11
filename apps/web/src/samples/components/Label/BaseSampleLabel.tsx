import { cn } from "@app/cn";
import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentPropsWithoutRef, ElementType, ReactNode } from "react";

const baseSampleLabelVariants = cva(
	"inline-flex items-center gap-1 bg-white border border-gray-300 rounded-md [&_svg]:text-[var(--user-color)]",
	{
		variants: {
			size: {
				sm: "text-sm font-medium px-1.5 py-0.5",
				md: "text-base px-2 py-1",
			},
		},
		defaultVariants: {
			size: "md",
		},
	},
);

type BaseSampleLabelProps = VariantProps<typeof baseSampleLabelVariants> & {
	children: ReactNode;
	className?: string;
	color?: string;
	as?: ElementType;
};

/**
 * The base sample label component
 */
export function BaseSampleLabel({
	children,
	className,
	color,
	size,
	as: Component = "span",
	...props
}: BaseSampleLabelProps & ComponentPropsWithoutRef<"span" | "button">) {
	const formattedColor = color?.startsWith("#")
		? color
		: color
			? `#${color}`
			: undefined;

	return (
		<Component
			className={cn(baseSampleLabelVariants({ size }), className)}
			style={
				{
					"--user-color": formattedColor,
				} as React.CSSProperties
			}
			{...props}
		>
			{children}
		</Component>
	);
}
