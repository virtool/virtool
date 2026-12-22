import Button from "@base/Button";
import CopyField from "@base/CopyField";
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
import type { Permissions, ServiceAccount } from "@virtool/contracts";
import { emptyPermissions } from "@virtool/contracts";
import { useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { useCreateApiKey } from "../queries";
import ApiKeyAdministratorInfo from "./ApiKeyAdministratorInfo";
import ApiKeyPermissions from "./ApiKeyPermissions";

type FormValues = {
	name: string;
	permissions: Permissions;
};

type ApiKeyCreateProps = {
	/** The service account that holds the key. Omit for the signed-in user */
	serviceAccount?: ServiceAccount;
};

/**
 * Displays a dialog to create an API key
 */
export default function ApiKeyCreate({ serviceAccount }: ApiKeyCreateProps) {
	const [open, setOpen] = useState(false);
	const [copied, setCopied] = useState(false);
	const [newKey, setNewKey] = useState("");
	const mutation = useCreateApiKey(serviceAccount?.id);

	const {
		formState: { errors },
		handleSubmit,
		control,
		register,
		reset,
	} = useForm<FormValues>({
		defaultValues: {
			name: "",
			permissions: emptyPermissions(),
		},
	});

	const showCreated = Boolean(newKey);

	function handleOpenChange(open: boolean) {
		if (!open) {
			setCopied(false);
			setNewKey("");
			reset();
		}
		setOpen(open);
	}

	function onSubmit({ name, permissions }: FormValues) {
		mutation.mutate(
			{ name, permissions },
			{
				onSuccess: (data) => {
					setNewKey(data.key ?? "");
				},
			},
		);
	}

	return (
		<Dialog open={open} onOpenChange={handleOpenChange}>
			<Button as={DialogTrigger} color="blue">
				Create
			</Button>
			<DialogContent>
				<DialogTitle>
					{showCreated ? "API Key Created" : "Create API Key"}
				</DialogTitle>
				<DialogDescription>
					{showCreated
						? "Copy this key now. It won’t be shown again."
						: "Create a new key for accessing the Virtool API."}
				</DialogDescription>
				{showCreated ? (
					<>
						<CopyField
							label="API key"
							value={newKey}
							onCopy={() => setCopied(true)}
						/>
						<DialogFooter>
							<Button
								color={copied ? "blue" : "gray"}
								onClick={() => handleOpenChange(false)}
							>
								Done
							</Button>
						</DialogFooter>
					</>
				) : (
					<form onSubmit={handleSubmit(onSubmit)}>
						{!serviceAccount && <ApiKeyAdministratorInfo />}
						<Field>
							<FieldLabel>Name</FieldLabel>
							<Input
								aria-required
								{...register("name", {
									required: "Provide a name for the key",
								})}
							/>
							<FieldError errors={[errors.name]} />
						</Field>

						<FieldSet>
							<FieldLegend variant="label">Permissions</FieldLegend>
							<Controller
								control={control}
								render={({ field: { onChange, value } }) => (
									<ApiKeyPermissions
										keyPermissions={value}
										onChange={onChange}
										serviceAccount={serviceAccount}
									/>
								)}
								name="permissions"
							/>
						</FieldSet>

						<DialogFooter>
							<SaveButton />
						</DialogFooter>
					</form>
				)}
			</DialogContent>
		</Dialog>
	);
}
