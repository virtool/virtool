import Box, { BoxGroup } from "@base/Box";
import { Empty, EmptyDescription, EmptyMedia, EmptyTitle } from "@base/Empty";
import ExternalLink from "@base/ExternalLink";
import LoadingPlaceholder from "@base/LoadingPlaceholder";
import QueryError from "@base/QueryError";
import SectionHeader from "@base/SectionHeader";
import type { ServiceAccount } from "@virtool/contracts";
import { KeyRound } from "lucide-react";
import { useFetchApiKeys } from "../queries";
import ApiKeyCreate from "./ApiKeyCreate";
import ApiKeyItem from "./ApiKeyItem";

type ApiKeysProps = {
	/** The service account that holds the keys. Omit for the signed-in user */
	serviceAccount?: ServiceAccount;
};

/**
 * A component to manage and display the API keys of the signed-in user or of a
 * service account
 */
export default function ApiKeys({ serviceAccount }: ApiKeysProps) {
	const { data, isPending, isError } = useFetchApiKeys(serviceAccount?.id);
	const Heading = serviceAccount ? "h3" : "h2";

	if (isError && !data) {
		return <QueryError noun="API keys" />;
	}

	if (isPending) {
		return <LoadingPlaceholder className="mt-36" />;
	}

	const keyComponents = data.map((key) => (
		<ApiKeyItem key={key.id} apiKey={key} serviceAccount={serviceAccount} />
	));

	return (
		<section>
			<SectionHeader level={serviceAccount ? 3 : 2}>
				<div className="flex items-start justify-between gap-4">
					<div>
						<Heading>API Keys</Heading>
						<p>
							Manage API keys for accessing the{" "}
							<ExternalLink href="https://www.virtool.ca/docs/api/uploads">
								Virtool API
							</ExternalLink>
							.
						</p>
					</div>
					<ApiKeyCreate serviceAccount={serviceAccount} />
				</div>
			</SectionHeader>

			{keyComponents.length ? (
				<BoxGroup>{keyComponents}</BoxGroup>
			) : (
				<Box>
					<Empty className="h-72">
						<EmptyMedia className="text-gray-400">
							<KeyRound size={40} strokeWidth={1.5} />
						</EmptyMedia>
						<EmptyTitle>No API keys found</EmptyTitle>
						<EmptyDescription>
							{serviceAccount
								? "This service account can’t use Virtool until it has an API key."
								: "You have not created any API keys yet."}
						</EmptyDescription>
					</Empty>
				</Box>
			)}
		</section>
	);
}
