import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogTitle,
	DialogTrigger,
} from "@base/Dialog";
import { IconButton } from "@base/Icon";
import SaveButton from "@base/SaveButton";
import type { Permissions, ServiceAccount } from "@virtool/contracts";
import { Pencil } from "lucide-react";
import { Controller, useForm } from "react-hook-form";
import { useUpdateApiKey } from "../queries";
import ApiKeyPermissions from "./ApiKeyPermissions";

type FormValues = {
	name: string;
	permissions: Permissions;
};

type ApiKeyEditProps = {
	id: number;
	permissions: Permissions;

	/** The service account that holds the key. Omit for the signed-in user */
	serviceAccount?: ServiceAccount;
};

export default function ApiKeyEdit({
	id,
	permissions,
	serviceAccount,
}: ApiKeyEditProps) {
	const updateMutation = useUpdateApiKey(serviceAccount?.id);
	const { handleSubmit, control } = useForm<FormValues>({
		defaultValues: { permissions },
	});

	function onSubmit({ permissions }: FormValues) {
		updateMutation.mutate({ keyId: id, permissions });
	}

	return (
		<Dialog>
			<DialogTrigger asChild>
				<IconButton IconComponent={Pencil} tip="Edit" />
			</DialogTrigger>
			<DialogContent>
				<DialogTitle>Edit API Key</DialogTitle>
				<DialogDescription>
					Modify the permissions for an existing API key.
				</DialogDescription>
				<form onSubmit={handleSubmit(onSubmit)}>
					<Controller
						control={control}
						render={({ field: { onChange, value } }) => (
							<ApiKeyPermissions
								className="mt-4"
								keyPermissions={value}
								onChange={onChange}
								serviceAccount={serviceAccount}
							/>
						)}
						name="permissions"
					/>

					<div className="flex items-center justify-end mb-2.5 gap-1.5">
						<SaveButton />
					</div>
				</form>
			</DialogContent>
		</Dialog>
	);
}
