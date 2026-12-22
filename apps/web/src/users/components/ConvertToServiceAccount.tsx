import Alert from "@base/Alert";
import Button from "@base/Button";
import DeleteDialog from "@base/DeleteDialog";
import { useNavigate } from "@tanstack/react-router";
import { useConvertToServiceAccount } from "@users/serviceAccounts";
import { useState } from "react";

type ConvertToServiceAccountProps = {
	userId: number;
	username: string;
};

/** A danger-zone control that turns a user into a service account for good. */
export function ConvertToServiceAccount({
	userId,
	username,
}: ConvertToServiceAccountProps) {
	const [open, setOpen] = useState(false);
	const mutation = useConvertToServiceAccount();
	const navigate = useNavigate();

	async function handleConfirm() {
		await mutation.mutateAsync(userId);
		await navigate({
			to: "/administration/service-accounts/$userId",
			params: { userId: String(userId) },
		});
	}

	return (
		<>
			<Alert className="flex !items-center justify-between" color="red">
				<span>
					Convert this user to a service account that can only use the API. This
					can’t be undone.
				</span>
				<Button color="red" onClick={() => setOpen(true)}>
					Convert
				</Button>
			</Alert>
			<DeleteDialog
				name={username}
				noun="User"
				title="Convert to Service Account"
				confirmLabel="Convert"
				message={
					<>
						<p>
							Convert <strong>{username}</strong>? This can’t be undone.
						</p>
						<ul className="mt-3 list-disc space-y-1 pl-5">
							<li>They are signed out and can’t sign in again.</li>
							<li>All credentials and API keys are removed.</li>
							<li>Their email address and administrator role are removed.</li>
							<li>Groups and earlier work are kept.</li>
							<li>The service needs a new API key.</li>
						</ul>
					</>
				}
				onConfirm={handleConfirm}
				onOpenChange={setOpen}
				open={open}
			/>
		</>
	);
}
