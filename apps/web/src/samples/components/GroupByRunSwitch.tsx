import Field, { FieldLabel } from "@base/Field";
import Switch from "@base/Switch";

type GroupByRunSwitchProps = {
	checked: boolean;
	onCheckedChange: (checked: boolean) => void;
};

/** Breaks a list of read files into a table for each run. */
export default function GroupByRunSwitch({
	checked,
	onCheckedChange,
}: GroupByRunSwitchProps) {
	return (
		<Field className="ml-2 gap-2 whitespace-nowrap" orientation="horizontal">
			<Switch checked={checked} onCheckedChange={onCheckedChange} />
			<FieldLabel className="cursor-pointer font-normal text-gray-700 text-sm">
				Group by run
			</FieldLabel>
		</Field>
	);
}
