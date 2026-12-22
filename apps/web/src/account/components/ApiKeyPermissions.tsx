import { useFetchAccount } from "@account/account";
import { BoxGroup, BoxGroupSection } from "@base/Box";
import Checkbox from "@base/Checkbox";
import { FieldDescription } from "@base/Field";
import LoadingPlaceholder from "@base/LoadingPlaceholder";
import QueryError from "@base/QueryError";
import type {
	Permission,
	Permissions,
	ServiceAccount,
} from "@virtool/contracts";
import {
	AdministratorPermissions,
	hasSufficientAdminRole,
} from "@virtool/contracts";
import { sortBy } from "es-toolkit";

type ApiPermissionsProps = {
	className?: string;
	keyPermissions: Permissions;
	/** Callback function to handle permission selection */
	onChange: (permissions: Permissions) => void;

	/** The service account that holds the key. Omit for the signed-in user */
	serviceAccount?: ServiceAccount;
};

/**
 * Manages permissions for creating/updating an API key.
 *
 * Only a permission that the key's holder has can be changed.
 */
export default function ApiKeyPermissions({
	className,
	keyPermissions,
	onChange,
	serviceAccount,
}: ApiPermissionsProps) {
	const { data: account, isError } = useFetchAccount();

	// A service account never has an administrator role.
	const holder = serviceAccount
		? { administratorRole: null, permissions: serviceAccount.permissions }
		: account;

	if (!holder) {
		return isError ? (
			<QueryError noun="your account" />
		) : (
			<LoadingPlaceholder />
		);
	}

	const permissions = (
		Object.entries(keyPermissions) as [Permission, boolean][]
	).map(([name, allowed]) => ({ name, allowed }));

	const rowComponents = sortBy(permissions, [(p) => p.name]).map(
		(permission) => {
			const disabled =
				!hasSufficientAdminRole(
					AdministratorPermissions[permission.name],
					holder.administratorRole,
				) && !holder.permissions[permission.name];

			return (
				<BoxGroupSection key={permission.name}>
					<Checkbox
						checked={permission.allowed}
						id={`ApiPermission-${permission.name}`}
						label={permission.name}
						onClick={
							disabled
								? undefined
								: () =>
										onChange({
											...keyPermissions,
											[permission.name]: !permission.allowed,
										})
						}
					/>
				</BoxGroupSection>
			);
		},
	);

	return (
		<div className={className}>
			<FieldDescription className="mt-0 mb-2">
				Permissions limit what the key can change. The key can read all the data
				that {serviceAccount ? "the service account" : "you"} can read.
			</FieldDescription>
			<BoxGroup>{rowComponents}</BoxGroup>
		</div>
	);
}
