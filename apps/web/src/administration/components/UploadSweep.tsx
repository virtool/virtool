import {
	useSuspenseSettings,
	useUpdateSettings,
} from "@administration/queries";
import Box, { BoxGroup, BoxGroupSection } from "@base/Box";
import Field, {
	FieldContent,
	FieldDescription,
	FieldError,
	FieldLabel,
	FieldTitle,
} from "@base/Field";
import Input from "@base/Input";
import SaveButton from "@base/SaveButton";
import SectionHeader from "@base/SectionHeader";
import Switch from "@base/Switch";
import {
	UPLOAD_SWEEP_AGE_DAYS_CEILING,
	UPLOAD_SWEEP_AGE_DAYS_FLOOR,
} from "@virtool/contracts";
import { useForm } from "react-hook-form";

type UploadSweepFormValues = {
	ageDays: number;
};

const RANGE_MESSAGE = `The age must be from ${UPLOAD_SWEEP_AGE_DAYS_FLOOR} to ${UPLOAD_SWEEP_AGE_DAYS_CEILING} days.`;

/** The instance settings for the hourly deletion of uploads that are pending deletion. */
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

	function setEnabled(uploadSweepEnabled: boolean) {
		enabledMutation.mutate({ uploadSweepEnabled });
	}

	return (
		<section>
			<SectionHeader level={3}>
				<h3>Upload Cleanup</h3>
				<p>
					Virtool deletes unfinished uploads that are older than the age limit,
					and the remaining records and files of deleted uploads.
				</p>
			</SectionHeader>
			<Box className="px-5 py-4">
				<FieldLabel variant="row">
					<Field className="flex-1 gap-5" orientation="horizontal">
						<FieldContent>
							<FieldTitle>Clean up uploads</FieldTitle>
							<FieldDescription>
								Each hour, Virtool permanently deletes the uploads that are
								pending deletion.
							</FieldDescription>
						</FieldContent>
						<Switch
							checked={data.uploadSweepEnabled}
							disabled={enabledMutation.isPending}
							onCheckedChange={setEnabled}
						/>
					</Field>
				</FieldLabel>
			</Box>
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
