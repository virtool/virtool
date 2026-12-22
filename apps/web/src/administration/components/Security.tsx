import SectionHeader from "@base/SectionHeader";
import MfaPolicy from "./MfaPolicy";
import MinimumPasswordLength from "./MinimumPasswordLength";

/** The administration page for the instance's password and two-factor policies. */
export default function Security() {
	return (
		<section className="flex flex-col gap-4">
			<SectionHeader className="mb-0">
				<h2>Security</h2>
			</SectionHeader>
			<MinimumPasswordLength />
			<MfaPolicy />
		</section>
	);
}
