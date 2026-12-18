import { BoxGroup, BoxGroupTable } from "@base/Box";
import { InitialIcon } from "@base/Icon";
import Label from "@base/Label";
import Link from "@base/Link";
import ListEmpty from "@base/ListEmpty";
import SectionHeader from "@base/SectionHeader";
import { TableHead } from "@base/Table";
import { useSuspenseServiceAccounts } from "@users/serviceAccounts";
import { Bot } from "lucide-react";
import { CreateServiceAccount } from "./CreateServiceAccount";

/** The list of service accounts, with a control to create one. */
export default function ServiceAccounts() {
	const { data } = useSuspenseServiceAccounts();

	return (
		<>
			<SectionHeader>
				<div className="flex items-start justify-between gap-4">
					<div>
						<h2>Services</h2>
						<p>Manage accounts for remote services that use the API.</p>
					</div>
					<CreateServiceAccount />
				</div>
			</SectionHeader>
			{data.length ? (
				<BoxGroup>
					<BoxGroupTable variant="data">
						<TableHead>
							<th scope="col">Username</th>
							<th className="w-48" scope="col">
								Primary Group
							</th>
							<th className="w-36" scope="col">
								Status
							</th>
						</TableHead>
						<tbody>
							{data.map((account) => (
								<tr key={account.id}>
									<td>
										<span className="flex items-center gap-2 font-medium">
											<InitialIcon icon={Bot} label="Service" size="md" />
											<Link
												to="/administration/service-accounts/$userId"
												params={{ userId: String(account.id) }}
											>
												{account.username}
											</Link>
										</span>
									</td>
									<td>
										{account.primaryGroup && (
											<Label>{account.primaryGroup.name}</Label>
										)}
									</td>
									<td>
										<Label color={account.active ? "green" : "gray"}>
											{account.active ? "Active" : "Deactivated"}
										</Label>
									</td>
								</tr>
							))}
						</tbody>
					</BoxGroupTable>
				</BoxGroup>
			) : (
				<ListEmpty
					icon={Bot}
					title="No service accounts found"
					description="Create one to give a remote service access to the API."
				/>
			)}
		</>
	);
}
