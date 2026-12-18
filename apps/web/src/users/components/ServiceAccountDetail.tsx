import ApiKeys from "@account/components/ApiKeys";
import { InitialIcon } from "@base/Icon";
import SectionHeader from "@base/SectionHeader";
import { useUpdateUser } from "@users/queries";
import { useSuspenseServiceAccount } from "@users/serviceAccounts";
import { Bot } from "lucide-react";
import { UserActivationBanner } from "./UserActivationBanner";
import UserGroups from "./UserGroups";
import Username from "./Username";
import UserPermissions from "./UserPermissions";

type ServiceAccountDetailProps = {
	/** The user id of the service account */
	userId: number;
};

/** The detailed view of a service account, with its groups and API keys. */
export default function ServiceAccountDetail({
	userId,
}: ServiceAccountDetailProps) {
	const { data } = useSuspenseServiceAccount(userId);
	const mutation = useUpdateUser({ kind: "service" });
	const { active, groups, id, permissions, primaryGroup, username } = data;

	return (
		<div>
			<SectionHeader>
				<h2 className="flex min-w-0 items-center gap-3">
					<InitialIcon icon={Bot} label="Service" size="xl" />
					<span className="truncate">{username}</span>
				</h2>
			</SectionHeader>

			<Username key={id} id={id} kind="service" username={username} />

			<div className="mb-4 md:grid md:grid-cols-2 md:gap-x-4">
				<UserGroups
					kind="service"
					memberGroups={groups}
					primaryGroup={primaryGroup}
					userId={id}
				/>
				<UserPermissions permissions={permissions} />
			</div>

			<ApiKeys serviceAccount={data} />

			<section className="mt-6">
				<SectionHeader level={3}>
					<h3>Danger Zone</h3>
				</SectionHeader>
				<UserActivationBanner
					noun="service account"
					onClick={() =>
						mutation.mutate({ userId: id, update: { active: !active } })
					}
					verb={active ? "deactivate" : "activate"}
				/>
			</section>
		</div>
	);
}
