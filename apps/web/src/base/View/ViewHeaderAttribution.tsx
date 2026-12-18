import { cn } from "@app/cn";
import Attribution from "@base/Attribution";
import type { UserNested } from "@virtool/contracts";

type ViewHeaderAttributionProps = {
	className?: string;
	time: Date | null;
	user?: UserNested | null;
	verb?: string;
};

export default function ViewHeaderAttribution({
	className,
	...rest
}: ViewHeaderAttributionProps) {
	return <Attribution className={cn("text-sm mt-1", className)} {...rest} />;
}
