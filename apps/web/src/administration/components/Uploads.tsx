import SectionHeader from "@base/SectionHeader";
import MaxUploadSize from "./MaxUploadSize";
import UploadSweep from "./UploadSweep";

/** The administration page for the instance's upload settings. */
export default function Uploads() {
	return (
		<section className="flex flex-col gap-4">
			<SectionHeader className="mb-0">
				<h2>Uploads</h2>
			</SectionHeader>
			<MaxUploadSize />
			<UploadSweep />
		</section>
	);
}
