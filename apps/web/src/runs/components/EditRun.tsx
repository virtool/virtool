import {
	Dialog,
	DialogContent,
	DialogFooter,
	DialogTitle,
	DialogTrigger,
} from "@base/Dialog";
import Field, { FieldDescription, FieldError, FieldLabel } from "@base/Field";
import { IconButton } from "@base/Icon";
import Input from "@base/Input";
import LoadingPlaceholder from "@base/LoadingPlaceholder";
import QueryError from "@base/QueryError";
import SaveButton from "@base/SaveButton";
import Select, { SelectButton, SelectContent, SelectItem } from "@base/Select";
import { useTechnicianGate } from "@runs/hooks";
import { useFetchInstruments, useUpdateRun } from "@runs/queries";
import { getGroupNames } from "@runs/utils";
import { useListUsers } from "@users/queries";
import type { Run, UserNested } from "@virtool/contracts";
import { ChevronDown, Pencil } from "lucide-react";
import { useState } from "react";
import { Controller, useForm } from "react-hook-form";

/** Stands in for an unset technician, because Radix reserves the empty string. */
const noTechnician = "none";

/**
 * The users who can be chosen as technician. The current technician is always
 * one of them, even when their account is no longer active.
 */
function getTechnicianOptions(
	users: UserNested[],
	technician: UserNested | null,
): UserNested[] {
	const people = users.filter((user) => user.kind === "human");

	return technician && !people.some((user) => user.id === technician.id)
		? [technician, ...people]
		: people;
}

type EditRunFormValues = {
	name: string;
	technician: string;
};

type EditRunFormProps = {
	onClose: () => void;
	run: Run;
	users: UserNested[];
};

function EditRunForm({ onClose, run, users }: EditRunFormProps) {
	const mutation = useUpdateRun(run.id);
	const { data: instruments } = useFetchInstruments();
	const owners =
		instruments?.find((item) => item.id === run.instrument?.id)?.groups ?? [];
	const { blockingGroups, isPending: isPendingGate } = useTechnicianGate(run);
	const canChangeTechnician = !isPendingGate && blockingGroups.length === 0;
	const currentTechnician = run.technician
		? String(run.technician.id)
		: noTechnician;
	const {
		control,
		formState: { dirtyFields, errors },
		handleSubmit,
		register,
	} = useForm<EditRunFormValues>({
		defaultValues: {
			name: run.name,
			technician: currentTechnician,
		},
	});

	// Only changed fields are sent, so a save doesn't undo a claim that someone
	// made while the dialog was open. A technician picked before the user lost the
	// right to change it is left out, so the name can still be saved.
	function onSubmit({ name, technician }: EditRunFormValues) {
		mutation.mutate(
			{
				name: dirtyFields.name ? name : undefined,
				technicianId:
					canChangeTechnician && dirtyFields.technician
						? technician === noTechnician
							? null
							: Number(technician)
						: undefined,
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
			<Controller
				control={control}
				name="technician"
				render={({ field: { onChange, value } }) => (
					<Field data-disabled={!canChangeTechnician}>
						<FieldLabel>Technician</FieldLabel>
						<Select
							disabled={!canChangeTechnician}
							onValueChange={onChange}
							value={canChangeTechnician ? value : currentTechnician}
						>
							<SelectButton className="w-full normal-case" icon={ChevronDown} />
							<SelectContent>
								<SelectItem value={noTechnician}>None</SelectItem>
								{getTechnicianOptions(users, run.technician).map((user) => (
									<SelectItem
										className="normal-case"
										key={user.id}
										value={String(user.id)}
									>
										{user.username}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
						{owners.length > 0 && (
							<FieldDescription>
								{blockingGroups.length > 0
									? `Only administrators, the current technician, and members of ${getGroupNames(blockingGroups)} can change the technician.`
									: `Only members of ${getGroupNames(owners)} can be the technician, because they own the instrument.`}
							</FieldDescription>
						)}
					</Field>
				)}
			/>
			<DialogFooter>
				<SaveButton disabled={mutation.isPending} />
			</DialogFooter>
		</form>
	);
}

function EditRunContent({ onClose, run }: Omit<EditRunFormProps, "users">) {
	const { data: users, isError, isPending } = useListUsers();

	if (isError && !users) {
		return <QueryError noun="users" />;
	}

	if (isPending) {
		return <LoadingPlaceholder />;
	}

	return <EditRunForm onClose={onClose} run={run} users={users} />;
}

/** A dialog for changing the name and technician of a run. */
export default function EditRun({ run }: { run: Run }) {
	const [open, setOpen] = useState(false);

	return (
		<Dialog onOpenChange={setOpen} open={open}>
			<IconButton
				as={DialogTrigger}
				color="gray"
				IconComponent={Pencil}
				tip="modify"
			/>
			<DialogContent>
				<DialogTitle>Edit Run</DialogTitle>
				<EditRunContent onClose={() => setOpen(false)} run={run} />
			</DialogContent>
		</Dialog>
	);
}
