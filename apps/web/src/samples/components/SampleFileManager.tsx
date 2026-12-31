import { useCheckAdminRoleOrPermission } from "@administration/hooks";
import { ContainerNarrow } from "@base/Container";
import { useInstrumentGate } from "@runs/hooks";
import { getSampleRestrictionMessage } from "@runs/utils";
import {
	FileManager,
	type SelectionContext,
} from "@uploads/components/FileManager";
import { getReadsForUpload } from "@uploads/pairing";
import type {
	GroupMinimal,
	Label,
	SortDirection,
	Upload,
	UploadSortField,
} from "@virtool/contracts";
import { uniqBy } from "es-toolkit";
import CreateSampleFromFile from "./Create/CreateSampleFromFile";
import CreateSamplesFromFiles from "./Create/CreateSamplesFromFiles";
import GroupByRunSwitch from "./GroupByRunSwitch";
import RestrictionNote from "./RestrictionNote";
import RunFileFilterBar from "./RunFileFilterBar";

type SampleFileManagerProps = {
	direction: SortDirection;
	/** Breaks the list into a table for each run, unless it is limited to one */
	groupByRun: boolean;
	labels: Label[];
	/** Shows the files of every run */
	onClearRun: () => void;
	page: number;
	/** Limits the list to the files of one run */
	runId?: number;
	setGroupByRun: (groupByRun: boolean) => void;
	setPage: (page: number) => void;
	setSort: (sort: UploadSortField, direction: SortDirection) => void;
	sort?: UploadSortField;
};

/** Say who can use a file, in few enough words to fit under its name. */
function getMembersOnlyLabel(groups: GroupMinimal[]): string {
	const [group, ...others] = groups;

	return others.length === 0 && group
		? `${group.name} members only`
		: `Members of ${groups.length} groups only`;
}

/** Say how many selected files can't be used, beside the number selected. */
function getUnusableLabel(count: number, selectedCount: number): string {
	if (count < selectedCount) {
		return `${count} can't be used`;
	}

	return count === 1 ? "Can't be used" : "None can be used";
}

export default function SampleFileManager({
	direction,
	groupByRun,
	labels,
	onClearRun,
	page,
	runId,
	setGroupByRun,
	setPage,
	setSort,
	sort,
}: SampleFileManagerProps) {
	const { hasPermission: canCreate } =
		useCheckAdminRoleOrPermission("create_sample");
	const { getBlockingGroups } = useInstrumentGate();

	function getUploadBlockingGroups(upload: Upload): GroupMinimal[] {
		return getBlockingGroups(upload.header?.instrument);
	}

	// A file is unusable when it or its mate is blocked, because a sample takes
	// both. Returns whichever of the two is blocked, preferring the file itself.
	function findBlockedRead(
		upload: Upload,
		uploads: Upload[],
	): Upload | undefined {
		return [upload, ...getReadsForUpload(upload, uploads)].find(
			(read) => getUploadBlockingGroups(read).length > 0,
		);
	}

	function renderItemNote(
		upload: Upload,
		uploads: Upload[],
		hasRunNote: boolean,
	) {
		const blocked = findBlockedRead(upload, uploads);

		if (!blocked) {
			return null;
		}

		const groups = getUploadBlockingGroups(blocked);
		const members = getMembersOnlyLabel(groups);

		if (blocked.id !== upload.id) {
			return (
				<RestrictionNote
					message={getSampleRestrictionMessage(
						groups,
						`this file's mate, ${blocked.name}`,
					)}
				>
					Mate: {members}
				</RestrictionNote>
			);
		}

		// The note of the run already says it for all of the run's files.
		if (hasRunNote) {
			return null;
		}

		return (
			<RestrictionNote
				message={getSampleRestrictionMessage(groups, "this file")}
			>
				{members}
			</RestrictionNote>
		);
	}

	// The files of a run share its instrument, so any of them stands for the run.
	function renderRunNote(upload: Upload) {
		const groups = getUploadBlockingGroups(upload);

		return groups.length > 0
			? getSampleRestrictionMessage(groups, "this run")
			: null;
	}

	function renderSelectionAction(
		selected: Upload[],
		_clear: () => void,
		remove: (uploads: Upload[]) => void,
		{ readyFiles, selectedCount }: SelectionContext,
	) {
		const usable: Upload[] = [];
		const unusable: Upload[] = [];
		const blockedReads: Upload[] = [];

		for (const upload of selected) {
			// The mate may be selected on another page, or listed but not selected.
			const blocked =
				findBlockedRead(upload, selected) ??
				findBlockedRead(upload, readyFiles);

			if (blocked) {
				unusable.push(upload);
				blockedReads.push(blocked);
			} else {
				usable.push(upload);
			}
		}

		const message =
			unusable.length > 0
				? getSelectionMessage(unusable, blockedReads, selectedCount)
				: "";

		return (
			<>
				{/* Stays mounted so that screen readers announce the text. */}
				<p className="sr-only" role="status">
					{message}
				</p>
				{/* Short, because a sentence would wrap and push the list down. */}
				{message && (
					<span className="mr-2 whitespace-nowrap">
						<RestrictionNote message={message}>
							{getUnusableLabel(unusable.length, selectedCount)}
						</RestrictionNote>
					</span>
				)}
				<CreateSamplesFromFiles
					disallowed={unusable.length > 0 && usable.length === 0}
					labels={labels}
					onCreated={remove}
					selected={usable}
				/>
			</>
		);
	}

	// Say how many selected files are left out of sample creation, and why.
	function getSelectionMessage(
		unusable: Upload[],
		blockedReads: Upload[],
		selectedCount: number,
	): string {
		const count = unusable.length;
		const isOne = count === 1;

		let subject = `${count} of ${selectedCount} selected files`;

		if (count === selectedCount) {
			subject = isOne ? "The selected file" : "None of the selected files";
		}

		const verb = count === selectedCount && !isOne ? "can" : "can't";

		const hasBlockedMate = unusable.some(
			(upload) => getUploadBlockingGroups(upload).length === 0,
		);

		let source = isOne ? "it" : "them";

		if (hasBlockedMate) {
			source += isOne ? " or its mate" : " or their mates";
		}

		const owners = blockedReads.map(getUploadBlockingGroups);
		const groups = uniqBy(owners.flat(), (group) => group.id);
		const isSharedOwnership = owners.every(
			(owner) => owner.length === groups.length,
		);

		// Naming every group as able to use every file would be wrong when the
		// files' instruments have different owners.
		const reason = isSharedOwnership
			? getSampleRestrictionMessage(groups, source)
			: `Only members of each instrument's owning groups (${groups.map((group) => group.name).join(", ")}) can create samples from ${source}.`;

		return `${subject} ${verb} be used. ${reason}`;
	}

	return (
		<ContainerNarrow>
			<FileManager
				accept={{
					"application/gzip": [".fasta.gz", ".fa.gz", ".fastq.gz", ".fq.gz"],
					"application/x-bzip2": [".fastq.bz2", ".fq.bz2"],
					"text/plain": [".fasta", ".fa", ".fastq", ".fq"],
				}}
				controls={
					runId === undefined ? (
						<GroupByRunSwitch
							checked={groupByRun}
							onCheckedChange={setGroupByRun}
						/>
					) : undefined
				}
				direction={direction}
				fileType="reads"
				filters={
					runId !== undefined && (
						<RunFileFilterBar onClear={onClearRun} runId={runId} />
					)
				}
				groupByRun={groupByRun}
				// Remounts when the run changes, so files outside the new list are
				// neither left selected nor shown while it loads.
				key={runId ?? "all"}
				page={page}
				hint="Supports plain or gzipped FASTA and FASTQ, and bzip2 compressed FASTQ"
				regex={/\.f(ast)?q(\.(gz|bz2))?$/}
				renderItemAction={
					canCreate
						? (upload, uploads) =>
								findBlockedRead(upload, uploads) ? null : (
									<CreateSampleFromFile
										labels={labels}
										upload={upload}
										uploads={uploads}
									/>
								)
						: undefined
				}
				renderItemNote={canCreate ? renderItemNote : undefined}
				renderRunNote={canCreate ? renderRunNote : undefined}
				renderSelectionAction={canCreate ? renderSelectionAction : undefined}
				runId={runId}
				setPage={setPage}
				setSort={setSort}
				sort={sort}
			/>
		</ContainerNarrow>
	);
}
