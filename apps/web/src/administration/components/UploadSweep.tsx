import {
	useSuspenseSettings,
	useUpdateSettings,
} from "@administration/queries";
import { BoxGroup, BoxGroupSection } from "@base/Box";
import Field, { FieldError, FieldLabel } from "@base/Field";
import Input from "@base/Input";
import SaveButton from "@base/SaveButton";
import SectionHeader from "@base/SectionHeader";
import {
	UPLOAD_SWEEP_AGE_DAYS_CEILING,
	UPLOAD_SWEEP_AGE_DAYS_FLOOR,
} from "@virtool/contracts";
import { useForm } from "react-hook-form";
import SettingsCheckbox from "./SettingsCheckbox";

type UploadSweepFormValues = {
	ageDays: number;
};

const RANGE_MESSAGE = `The age must be from ${UPLOAD_SWEEP_AGE_DAYS_FLOOR} to ${UPLOAD_SWEEP_AGE_DAYS_CEILING} days.`;

/** The instance settings for the daily deletion of abandoned uploads. */
export default function UploadSweep() {
	const { data } = useSuspenseSettings();
	const ageMutation = useUpdateSettings();
	const enabledMutation = useUpdateSettings();

	const {
		formState: { errors },
		handleSubmit,
		register,
	} = useForm<UploadSweepFormValues>({
		values: { ageDays: data.uploadSweepAgeDays },
	});

	function save({ ageDays }: UploadSweepFormValues) {
		ageMutation.mutate({ uploadSweepAgeDays: ageDays });
	}

	function onToggle() {
		enabledMutation.mutate({ uploadSweepEnabled: !data.uploadSweepEnabled });
	}

	return (
		<section>
			<SectionHeader level={3}>
				<h3>Abandoned Uploads</h3>
				<p>
					An upload is abandoned if its transfer did not finish, or if it was
					reserved for a sample that was not created.
				</p>
			</SectionHeader>
			<SettingsCheckbox
				description="Each day, Virtool permanently deletes abandoned uploads that are older than the age limit."
				disabled={enabledMutation.isPending}
				enabled={data.uploadSweepEnabled}
				onToggle={onToggle}
				title="Delete abandoned uploads"
			/>
			{data.uploadSweepEnabled && (
				<BoxGroup>
					<BoxGroupSection>
						<form onSubmit={handleSubmit(save)}>
							<Field>
								<FieldLabel>Age limit (days)</FieldLabel>
								<Input
									step={1}
									type="number"
									{...register("ageDays", {
										valueAsNumber: true,
										required: "An age is required.",
										min: {
											value: UPLOAD_SWEEP_AGE_DAYS_FLOOR,
											message: RANGE_MESSAGE,
										},
										max: {
											value: UPLOAD_SWEEP_AGE_DAYS_CEILING,
											message: RANGE_MESSAGE,
										},
									})}
								/>
								<FieldError errors={[errors.ageDays]} />
							</Field>
							<div className="flex justify-end">
								<SaveButton />
							</div>
						</form>
					</BoxGroupSection>
				</BoxGroup>
			)}
		</section>
	);
}
