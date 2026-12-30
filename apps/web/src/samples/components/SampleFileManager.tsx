import { useCheckAdminRoleOrPermission } from "@administration/hooks";
import { ContainerNarrow } from "@base/Container";
import { useInstrumentGate } from "@runs/hooks";
import { FileManager } from "@uploads/components/FileManager";
import { getReadsForUpload } from "@uploads/pairing";
import type {
	Label,
	SortDirection,
	Upload,
	UploadSortField,
} from "@virtool/contracts";
import CreateSampleFromFile from "./Create/CreateSampleFromFile";
import CreateSamplesFromFiles from "./Create/CreateSamplesFromFiles";

type SampleFileManagerProps = {
	direction: SortDirection;
	labels: Label[];
	page: number;
	setPage: (page: number) => void;
	setSort: (sort: UploadSortField, direction: SortDirection) => void;
	sort?: UploadSortField;
};

export default function SampleFileManager({
	direction,
	labels,
	page,
	setPage,
	setSort,
	sort,
}: SampleFileManagerProps) {
	const { hasPermission: canCreate } =
		useCheckAdminRoleOrPermission("create_sample");
	const { getBlockingGroups } = useInstrumentGate();

	function isBlocked(upload: Upload): boolean {
		return getBlockingGroups(upload.header?.instrument).length > 0;
	}

	return (
		<ContainerNarrow>
			<FileManager
				accept={{
					"application/gzip": [".fasta.gz", ".fa.gz", ".fastq.gz", ".fq.gz"],
					"application/x-bzip2": [".fastq.bz2", ".fq.bz2"],
					"text/plain": [".fasta", ".fa", ".fastq", ".fq"],
				}}
				direction={direction}
				fileType="reads"
				page={page}
				hint="Supports plain or gzipped FASTA and FASTQ, and bzip2 compressed FASTQ"
				regex={/\.f(ast)?q(\.(gz|bz2))?$/}
				renderItemAction={
					canCreate
						? (upload, uploads) =>
								getReadsForUpload(upload, uploads).some(isBlocked) ? null : (
									<CreateSampleFromFile
										labels={labels}
										upload={upload}
										uploads={uploads}
									/>
								)
						: undefined
				}
				renderSelectionAction={
					canCreate
						? (selected, _clear, remove) => (
								<CreateSamplesFromFiles
									labels={labels}
									onCreated={remove}
									selected={selected.filter((upload) => !isBlocked(upload))}
								/>
							)
						: undefined
				}
				setPage={setPage}
				setSort={setSort}
				sort={sort}
			/>
		</ContainerNarrow>
	);
}
