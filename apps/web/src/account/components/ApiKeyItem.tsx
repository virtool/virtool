import Attribution from "@base/Attribution";
import { BoxGroupSection } from "@base/Box";
import { IconButton } from "@base/Icon";
import type { ApiKey, ServiceAccount } from "@virtool/contracts";
import { Trash } from "lucide-react";
import { useDeleteApiKey } from "../queries";
import ApiKeyEdit from "./ApiKeyEdit";

type ApiKeyItemProps = {
	apiKey: ApiKey;

	/** The service account that holds the key. Omit for the signed-in user */
	serviceAccount?: ServiceAccount;
};

/**
 * Display a condensed API key for use in a list of API keys
 */
export default function ApiKeyItem({
	apiKey,
	serviceAccount,
}: ApiKeyItemProps) {
	const permissionCount = Object.values(apiKey.permissions).reduce(
		(result, value) => result + (value ? 1 : 0),
		0,
	);

	const deleteMutation = useDeleteApiKey(serviceAccount?.id);

	return (
		<BoxGroupSection>
			<h4 className="grid items-center grid-cols-4">
				<span className="font-medium text-base">{apiKey.name}</span>
				<Attribution time={apiKey.createdAt} />
				<div className="text-right">
					{permissionCount} permission
					{permissionCount === 1 ? null : "s"}
				</div>
				<div className="flex justify-end">
					<ApiKeyEdit
						id={apiKey.id}
						permissions={apiKey.permissions}
						serviceAccount={serviceAccount}
					/>
					<IconButton
						color="red"
						IconComponent={Trash}
						onClick={() => deleteMutation.mutate({ keyId: apiKey.id })}
						tip="Delete"
					/>
				</div>
			</h4>
		</BoxGroupSection>
	);
}
