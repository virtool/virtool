import { byteSize } from "@app/format";
import Attribution from "@base/Attribution";
import { BoxGroupSection } from "@base/Box";
import { getReadDownloadName, type SampleReadUpload } from "@virtool/contracts";

type ReadItemProps = {
	downloadUrl: string;
	/** The stored name of the read file */
	name: string;
	sampleName: string;
	/** The size of the read file in bytes */
	size: number;
	/** The upload the read came from, if the sample still records one */
	upload?: SampleReadUpload | null;
};

/**
 * A condensed read item for use in a list of reads
 */
export default function ReadItem({
	downloadUrl,
	name,
	sampleName,
	size,
	upload,
}: ReadItemProps) {
	return (
		<BoxGroupSection className="flex items-start font-medium gap-4 justify-between">
			<div className="min-w-0">
				<a className="break-all" href={downloadUrl}>
					{getReadDownloadName(sampleName, name)}
				</a>
				{upload && (
					<div className="flex flex-wrap gap-x-2 mt-1 text-gray-600 text-sm">
						{upload.name && <span className="break-all">{upload.name}</span>}
						<Attribution
							time={upload.uploadedAt}
							user={upload.user}
							verb="uploaded"
						/>
					</div>
				)}
			</div>
			<span className="whitespace-nowrap">{byteSize(size, true)}</span>
		</BoxGroupSection>
	);
}
