import type { UploadHeader } from "@virtool/contracts";

/** A one-record FASTQ file with an Illumina header. */
export const ILLUMINA_FASTQ =
	"@M00123:42:000000000-ABCDE:1:1101:15589:1331 2:N:0:TAAGGCGA\nACGT\n+\nIIII\n";

/** The header of {@link ILLUMINA_FASTQ}. */
export const ILLUMINA_HEADER: UploadHeader = {
	flowcell: "000000000-ABCDE",
	instrument: "M00123",
	lane: 1,
	readSide: 2,
	runNumber: 42,
};
