import { useCheckAdminRole } from "@administration/hooks";
import { useFuse } from "@app/fuse";
import {
	Dialog,
	DialogContent,
	DialogFooter,
	DialogTitle,
	DialogTrigger,
} from "@base/Dialog";
import Field, { FieldError, FieldLabel } from "@base/Field";
import { IconButton } from "@base/Icon";
import Input from "@base/Input";
import LoadingPlaceholder from "@base/LoadingPlaceholder";
import MultiSelectComboBox from "@base/MultiSelectComboBox";
import QueryError from "@base/QueryError";
import SaveButton from "@base/SaveButton";
import { useListGroups } from "@groups/queries";
import { useUpdateInstrument } from "@runs/queries";
import type { GroupMinimal, Instrument } from "@virtool/contracts";
import { Pencil } from "lucide-react";
import { useState } from "react";
import { Controller, useForm } from "react-hook-form";

const groupSearchKeys = ["name"];

type EditInstrumentFormValues = {
	groups: GroupMinimal[];
	model: string;
	name: string;
};

type EditInstrumentFormProps = {
	groups: GroupMinimal[];
	instrument: Instrument;
	onClose: () => void;
};

function EditInstrumentForm({
	groups,
	instrument,
	onClose,
}: EditInstrumentFormProps) {
	const mutation = useUpdateInstrument(instrument.id);
	const { hasPermission: canChangeOwners } = useCheckAdminRole("base");
	const [results, term, setTerm] = useFuse<GroupMinimal>(
		groups,
		groupSearchKeys,
	);
	const {
		control,
		formState: { errors },
		handleSubmit,
		register,
	} = useForm<EditInstrumentFormValues>({
		defaultValues: {
			groups: instrument.groups,
			model: instrument.model ?? "",
			name: instrument.name,
		},
	});

	function onSubmit({ groups, model, name }: EditInstrumentFormValues) {
		mutation.mutate(
			{
				groups: canChangeOwners ? groups.map((group) => group.id) : undefined,
				model,
				name,
			},
			{ onSuccess: onClose },
		);
	}

	return (
		<form onSubmit={handleSubmit(onSubmit)}>
			<FieldError className="text-left">
				{mutation.isError && mutation.error.message}
			</FieldError>
			<Field>
				<FieldLabel>Name</FieldLabel>
				<Input
					aria-required
					{...register("name", {
						validate: (name) =>
							Boolean(name.trim()) || "A name must be provided",
					})}
				/>
				<FieldError errors={[errors.name]} />
			</Field>
			<Field>
				<FieldLabel>Model</FieldLabel>
				<Input {...register("model")} />
			</Field>
			{canChangeOwners && (
				<>
					<Controller
						control={control}
						name="groups"
						render={({ field: { onChange, value } }) => (
							<MultiSelectComboBox<GroupMinimal>
								items={results}
								itemToKey={(group) => String(group.id)}
								itemToString={(group) => group.name}
								label="Owning Groups"
								onChange={onChange}
								onTermChange={setTerm}
								placeholder="Select groups"
								selectedItems={value}
								term={term}
							/>
						)}
					/>
					<p className="mt-2 mb-6 text-gray-500 text-sm">
						Only members of these groups can create samples from the
						instrument's files and be the technician of its runs. With no
						groups, everyone can.
					</p>
				</>
			)}
			<DialogFooter>
				<SaveButton disabled={mutation.isPending} />
			</DialogFooter>
		</form>
	);
}

function EditInstrumentContent({
	instrument,
	onClose,
}: Omit<EditInstrumentFormProps, "groups">) {
	const { data: groups, isError, isPending } = useListGroups();

	if (isError && !groups) {
		return <QueryError noun="groups" />;
	}

	if (isPending) {
		return <LoadingPlaceholder />;
	}

	return (
		<EditInstrumentForm
			groups={groups}
			instrument={instrument}
			onClose={onClose}
		/>
	);
}

/**
 * A dialog for changing the name and model of an instrument. Administrators can
 * also change its owning groups.
 */
export default function EditInstrument({
	instrument,
}: {
	instrument: Instrument;
}) {
	const [open, setOpen] = useState(false);

	return (
		<Dialog onOpenChange={setOpen} open={open}>
			<IconButton
				ariaLabel={`Edit ${instrument.name}`}
				as={DialogTrigger}
				color="gray"
				IconComponent={Pencil}
				tip="modify"
			/>
			<DialogContent>
				<DialogTitle>Edit Instrument</DialogTitle>
				<EditInstrumentContent
					instrument={instrument}
					onClose={() => setOpen(false)}
				/>
			</DialogContent>
		</Dialog>
	);
}
