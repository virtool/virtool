import { registerUsernameInput } from "@app/usernameInput";
import Button from "@base/Button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogTitle,
	DialogTrigger,
} from "@base/Dialog";
import Field, {
	FieldError,
	FieldLabel,
	FieldLegend,
	FieldSet,
} from "@base/Field";
import Input from "@base/Input";
import SaveButton from "@base/SaveButton";
import { useListGroups } from "@groups/queries";
import { useNavigate } from "@tanstack/react-router";
import {
	type ServiceAccountCreation,
	useCreateServiceAccount,
} from "@users/serviceAccounts";
import { getGroupRemoval } from "@users/utils";
import { useState } from "react";
import { useForm } from "react-hook-form";
import GroupMembershipField from "./GroupMembershipField";

/** A dialog that creates a service account and then opens it. */
export function CreateServiceAccount() {
	const [open, setOpen] = useState(false);
	const mutation = useCreateServiceAccount();
	const navigate = useNavigate();
	const { data: groups = [] } = useListGroups();
	const {
		formState: { errors },
		handleSubmit,
		register,
		reset,
		setValue,
		watch,
	} = useForm<ServiceAccountCreation>({
		defaultValues: { username: "", groups: [], primaryGroup: null },
	});
	const selectedGroups = watch("groups");
	const primaryGroup = watch("primaryGroup");

	function handleOpenChange(next: boolean) {
		mutation.reset();
		reset();
		setOpen(next);
	}

	function onSubmit(values: ServiceAccountCreation) {
		mutation.mutate(values, {
			onSuccess: ({ id }) =>
				navigate({
					to: "/administration/service-accounts/$userId",
					params: { userId: String(id) },
				}),
		});
	}

	function removeGroup(id: number) {
		const { groups, clearsPrimary } = getGroupRemoval(
			selectedGroups,
			primaryGroup,
			id,
		);
		setValue("groups", groups);
		if (clearsPrimary) {
			setValue("primaryGroup", null);
		}
	}

	return (
		<Dialog open={open} onOpenChange={handleOpenChange}>
			<Button as={DialogTrigger} color="blue">
				Create
			</Button>
			<DialogContent>
				<DialogTitle>Create Service Account</DialogTitle>
				<DialogDescription>
					A service account can’t sign in. Give it an API key after you create
					it.
				</DialogDescription>
				<form onSubmit={handleSubmit(onSubmit)}>
					<Field>
						<FieldLabel>Username</FieldLabel>
						<Input
							aria-required
							autoComplete="off"
							{...registerUsernameInput(
								register("username", {
									required: "Please specify a username",
								}),
							)}
						/>
						<FieldError
							errors={[
								errors.username,
								mutation.isError
									? { message: mutation.error.message }
									: undefined,
							]}
						/>
					</Field>
					{groups.length > 0 && (
						<FieldSet>
							<FieldLegend variant="label">Groups</FieldLegend>
							<GroupMembershipField
								groups={groups}
								memberGroups={groups.filter((group) =>
									selectedGroups.includes(group.id),
								)}
								primaryGroupId={primaryGroup}
								onAdd={(id) => setValue("groups", [...selectedGroups, id])}
								onRemove={removeGroup}
								onPrimaryGroupChange={(id) => setValue("primaryGroup", id)}
								noun="service account"
							/>
						</FieldSet>
					)}
					<DialogFooter>
						<SaveButton />
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
