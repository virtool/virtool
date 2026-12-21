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
	MINIMUM_PASSWORD_LENGTH_CEILING,
	MINIMUM_PASSWORD_LENGTH_FLOOR,
} from "@virtool/contracts";
import { useForm } from "react-hook-form";

type MinimumPasswordLengthFormValues = {
	minimumPasswordLength: number;
};

const RANGE_MESSAGE = `The minimum must be from ${MINIMUM_PASSWORD_LENGTH_FLOOR} to ${MINIMUM_PASSWORD_LENGTH_CEILING} characters.`;

/** The instance setting for the fewest characters a new password can have. */
export default function MinimumPasswordLength() {
	const { data } = useSuspenseSettings();
	const mutation = useUpdateSettings();

	const {
		formState: { errors },
		handleSubmit,
		register,
	} = useForm<MinimumPasswordLengthFormValues>({
		values: { minimumPasswordLength: data.minimumPasswordLength },
	});

	function save({ minimumPasswordLength }: MinimumPasswordLengthFormValues) {
		mutation.mutate({ minimumPasswordLength });
	}

	return (
		<section>
			<SectionHeader level={3}>
				<h3>Minimum Password Length</h3>
				<p>
					New passwords must have at least this number of characters. A change
					applies when a user next sets a password. Existing passwords continue
					to work.
				</p>
			</SectionHeader>
			<BoxGroup>
				<BoxGroupSection>
					<form onSubmit={handleSubmit(save)}>
						<Field>
							<FieldLabel>Minimum (characters)</FieldLabel>
							<Input
								step={1}
								type="number"
								{...register("minimumPasswordLength", {
									valueAsNumber: true,
									required: "A minimum is required.",
									min: {
										value: MINIMUM_PASSWORD_LENGTH_FLOOR,
										message: RANGE_MESSAGE,
									},
									max: {
										value: MINIMUM_PASSWORD_LENGTH_CEILING,
										message: RANGE_MESSAGE,
									},
								})}
							/>
							<FieldError errors={[errors.minimumPasswordLength]} />
						</Field>
						<div className="flex justify-end">
							<SaveButton />
						</div>
					</form>
				</BoxGroupSection>
			</BoxGroup>
		</section>
	);
}
