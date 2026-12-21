import {
	useClearNcbiApiKey,
	useSetNcbiApiKey,
	useSuspenseSettings,
} from "@administration/queries";
import Alert from "@base/Alert";
import { BoxGroup, BoxGroupSection } from "@base/Box";
import Button from "@base/Button";
import DeleteDialog from "@base/DeleteDialog";
import ExternalLink from "@base/ExternalLink";
import Field, { FieldError, FieldLabel } from "@base/Field";
import { InputPassword } from "@base/Input";
import SaveButton from "@base/SaveButton";
import SectionHeader from "@base/SectionHeader";
import { TriangleAlert } from "lucide-react";
import { useForm } from "react-hook-form";

const ENCRYPTION_KEY_DOCS =
	"https://www.virtool.ca/docs/start/configuration#encryption-key";

type NcbiApiKeyFormValues = {
	apiKey: string;
};

/**
 * Set or clear the instance's NCBI API key.
 *
 * The key raises the rate limit NCBI applies to the deployment's GenBank
 * lookups from three requests a second to ten.
 *
 * **The field starts empty however the setting is stored.** The server reports
 * only whether a key is configured and whether it can be decrypted, never the
 * key itself in either form, so there is nothing to fill it in with — saving
 * replaces whatever is stored and clearing removes it.
 */
export default function NcbiApiKey() {
	const { data } = useSuspenseSettings();
	const setKey = useSetNcbiApiKey();
	const clearKey = useClearNcbiApiKey();

	const {
		formState: { errors },
		handleSubmit,
		register,
		reset,
	} = useForm<NcbiApiKeyFormValues>({ defaultValues: { apiKey: "" } });

	function save({ apiKey }: NcbiApiKeyFormValues) {
		setKey.mutate(apiKey.trim(), { onSuccess: () => reset() });
	}

	return (
		<section>
			<SectionHeader>
				<h2>NCBI API Key</h2>
				<p>
					Raise the rate limit NCBI applies to this instance when it looks up
					GenBank records.
				</p>
			</SectionHeader>
			<BoxGroup>
				{data.ncbiAvailability === "configuration_error" ? (
					<BoxGroupSection>
						<Alert color="red" icon={TriangleAlert} outerClassName="mb-0">
							<div aria-label="ncbi api key status" role="status">
								<h3 className="font-semibold">Configuration Error</h3>
								<p>
									The stored API key cannot be read with the encryption key this
									instance is running with. The key is still stored and has not
									been changed, and GenBank lookups continue at the rate limit
									NCBI applies without one. Restore the encryption key, or
									complete the rotation, by following{" "}
									<ExternalLink
										className="underline"
										href={ENCRYPTION_KEY_DOCS}
									>
										the encryption key guide
									</ExternalLink>
									.
								</p>
							</div>
						</Alert>
					</BoxGroupSection>
				) : null}
				<BoxGroupSection>
					<form onSubmit={handleSubmit(save)}>
						<Field>
							<FieldLabel>API Key</FieldLabel>
							<InputPassword
								autoComplete="off"
								placeholder={
									data.hasNcbiApiKey
										? "A key is configured"
										: "No key configured"
								}
								{...register("apiKey", {
									required: "An API key is required.",
								})}
							/>
							<FieldError errors={[errors.apiKey]} />
						</Field>
						<div className="flex justify-end gap-2">
							{data.hasNcbiApiKey ? (
								<DeleteDialog
									message={
										<>
											Removing the key returns GenBank lookups to the rate limit
											NCBI applies without one. The key cannot be recovered
											afterwards.
										</>
									}
									name="the stored NCBI API key"
									noun="API Key"
									onConfirm={async () => {
										await clearKey.mutateAsync();
										reset();
									}}
									trigger={
										<Button color="red" type="button">
											Remove
										</Button>
									}
								/>
							) : null}
							<SaveButton />
						</div>
					</form>
				</BoxGroupSection>
			</BoxGroup>
		</section>
	);
}
