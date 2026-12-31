import { useFetchAccount } from "@account/account";
import { checkAdminRoleOrPermissionsFromAccount } from "@administration/utils";
import { byteSize, pluralize } from "@app/format";
import { DEFAULT_PER_PAGE } from "@app/pagination";
import Alert from "@base/Alert";
import { BoxGroup, BoxGroupSection, BoxGroupTable } from "@base/Box";
import Button from "@base/Button";
import Link from "@base/Link";
import ListEmpty from "@base/ListEmpty";
import ListHeader from "@base/ListHeader";
import LoadingPlaceholder from "@base/LoadingPlaceholder";
import Pagination from "@base/Pagination";
import QueryError from "@base/QueryError";
import { nextSortDirection } from "@base/sorting";
import { useListSelection } from "@base/useListSelection";
import { ViewHeader, ViewHeaderTitle, ViewHeaderTitleBadge } from "@base/View";
import type {
	SortDirection,
	Upload,
	UploadRunGroup,
	UploadSortField,
	UploadType,
} from "@virtool/contracts";
import { capitalize } from "es-toolkit";
import { AlertCircle, FileUp } from "lucide-react";
import type { MouseEvent, ReactNode } from "react";
import { useState } from "react";
import type { Accept } from "react-dropzone";
import { useDeleteFiles, useListFiles, useUploadPolicy } from "../queries";
import { upload } from "../uploader";
import RunGroupHeader from "./RunGroupHeader";
import { UploadBar } from "./UploadBar";
import UploadItem from "./UploadItem";
import UploadTableHead from "./UploadTableHead";

/** What a selection action may need to know beyond the ready selected files. */
export type SelectionContext = {
	/** The ready files listed on the current page */
	readyFiles: Upload[];

	/** How many files are selected, ready or not */
	selectedCount: number;
};

type TableLabels = {
	caption: string;
	selectAllId: string;
	selectAllLabel: string;
};

export type FileManagerProps = {
	/* The MIME-types and extensions to accept. */
	accept: Accept;

	/* Controls for the view of the list, shown at the end of its toolbar. */
	controls?: ReactNode;

	/* The direction the sorted column is ordered in. */
	direction?: SortDirection;

	/* The type of file accepted. */
	fileType: UploadType;

	/* The active filters of the list, shown above it. */
	filters?: ReactNode;

	/* Breaks the list into a table for each run. Ignored when `runId` is given. */
	groupByRun?: boolean;

	/* A note shown under the upload prompt, describing the accepted file types. */
	hint?: ReactNode;

	page?: number;

	/* A regular expression to validate file names. */
	regex?: RegExp;

	/* Renders a remark under the name of a ready file, given the file and the
	   other ready files listed with it. `hasRunNote` tells whether the result of
	   `renderRunNote` for the file's run is already shown above the file. */
	renderItemNote?: (
		upload: Upload,
		uploads: Upload[],
		hasRunNote: boolean,
	) => ReactNode;

	/* Renders an extra control on each ready file item, given the file and the
	   other ready files listed with it. */
	renderItemAction?: (upload: Upload, uploads: Upload[]) => ReactNode;

	/* Renders a remark about a whole run, given one of its files. It is shown once
	   above the run's files when the list is grouped by run or limited to one. */
	renderRunNote?: (upload: Upload) => ReactNode;

	/* Renders a control acting on the ready files in the selection. The renderer stays mounted
	   while the list is mounted so it can preserve an in-progress action. */
	renderSelectionAction?: (
		selected: Upload[],
		clear: () => void,
		remove: (uploads: Upload[]) => void,
		context: SelectionContext,
	) => ReactNode;

	/* Limits the list to the files of one run. Nothing can be uploaded from it,
	   because a new file might not belong to the run. */
	runId?: number;

	setPage?: (page: number) => void;

	setSort?: (sort: UploadSortField, direction: SortDirection) => void;

	/* The column the list is sorted by, or undefined for newest first. */
	sort?: UploadSortField;
};

export function FileManager({
	accept,
	controls,
	direction = "descending",
	fileType,
	filters,
	groupByRun = false,
	hint,
	page = 1,
	regex,
	renderItemAction,
	renderItemNote,
	renderRunNote,
	renderSelectionAction,
	runId,
	setPage = () => {},
	setSort = () => {},
	sort,
}: FileManagerProps) {
	const {
		data: account,
		isPending: isPendingAccount,
		isError: isErrorAccount,
	} = useFetchAccount();
	const {
		data: files,
		isPending: isPendingFiles,
		isError: isErrorFiles,
	} = useListFiles(
		fileType,
		page,
		DEFAULT_PER_PAGE,
		sort,
		direction,
		runId,
		groupByRun && runId === undefined,
	);

	// The uploads themselves are held, not just their ids, so a selection made on
	// one page survives paging away from it.
	const selection = useListSelection<Upload>({
		getKey: (item) => item.id,
		resetKey: fileType,
	});
	const { mutate: deleteFiles } = useDeleteFiles();
	const { data: policy } = useUploadPolicy();
	const [rejected, setRejected] = useState<string[]>([]);

	if (isErrorAccount && !account) {
		return <QueryError noun="account" />;
	}

	if (isErrorFiles && !files) {
		return <QueryError noun="files" />;
	}

	if (isPendingFiles || isPendingAccount) {
		return <LoadingPlaceholder />;
	}

	const canUpload = checkAdminRoleOrPermissionsFromAccount(
		account,
		"upload_file",
	);
	const canDelete = checkAdminRoleOrPermissionsFromAccount(
		account,
		"remove_file",
	);
	const canSelect = canDelete || Boolean(renderSelectionAction);

	const title = `${fileType === "reads" ? "Read" : capitalize(fileType)} Files`;

	// Upload initialization enforces the limit even while the policy is loading.
	function handleDrop(acceptedFiles: File[]) {
		const maximum = policy?.maxUploadSize;
		const tooLarge =
			maximum === undefined
				? []
				: acceptedFiles.filter((file) => file.size > maximum);

		setRejected(tooLarge.map((file) => file.name));

		for (const file of acceptedFiles) {
			if (!tooLarge.includes(file)) {
				upload(file, fileType);
			}
		}
	}

	function handleDelete() {
		deleteFiles({ ids: selection.selected.map((item) => item.id) });
		selection.clear();
	}

	function removeFromSelection(uploads: Upload[]) {
		const removedIds = new Set(uploads.map((upload) => upload.id));
		selection.setSelected((selected) =>
			selected.filter((upload) => !removedIds.has(upload.id)),
		);
	}

	const visibleItems = files.items;
	const readyFiles = visibleItems.filter((item) => item.state === "ready");

	// A file can be selected while it is processing, so take the state of a listed
	// file from the list.
	const readySelected = selection.selected
		.map((item) => visibleItems.find((file) => file.id === item.id) ?? item)
		.filter((item) => item.state === "ready");

	function getEmptyDescription(): string {
		if (runId !== undefined) {
			return "There are no unused files from this run.";
		}

		return canUpload
			? "Upload a file to get started."
			: "No files have been uploaded yet.";
	}

	function handleSort(field: UploadSortField) {
		setSort(field, nextSortDirection(field, sort, direction));
	}

	function renderTable(
		items: Upload[],
		{ caption, selectAllId, selectAllLabel }: TableLabels,
	) {
		return (
			<BoxGroupTable className="table-fixed" variant="data">
				<caption className="sr-only">{caption}</caption>
				<UploadTableHead
					checked={selection.getVisibleState(items)}
					direction={direction}
					onSelectAll={
						canSelect ? () => selection.toggleVisible(items) : undefined
					}
					onSort={handleSort}
					selectAllId={selectAllId}
					selectAllLabel={selectAllLabel}
					sort={sort}
				/>
				<tbody>
					{items.map((item) => (
						<UploadItem
							{...item}
							action={
								item.state === "ready"
									? renderItemAction?.(item, readyFiles)
									: undefined
							}
							canDelete={canDelete}
							canRetry={canUpload}
							note={
								item.state === "ready"
									? renderItemNote?.(
											item,
											readyFiles,
											item.run !== null &&
												(files?.runGroups != null || runId !== undefined),
										)
									: undefined
							}
							checked={selection.isSelected(item)}
							key={item.id}
							onSelect={
								canSelect
									? (event: MouseEvent<HTMLButtonElement>) =>
											selection.select(item, {
												shiftKey: event.shiftKey,
												// Every listed file, so a range can span runs.
												visibleItems,
											})
									: undefined
							}
						/>
					))}
				</tbody>
			</BoxGroupTable>
		);
	}

	function renderRunGroup(group: UploadRunGroup) {
		const items = visibleItems.filter((item) => item.run?.id === group.run?.id);
		const source = group.run
			? `from ${group.run.name}`
			: "with no run detected";

		return (
			<section key={group.run?.id ?? "none"}>
				<RunGroupHeader
					group={group}
					note={group.run && items[0] && renderRunNote?.(items[0])}
				/>
				{renderTable(items, {
					caption: `${title} ${source}`,
					selectAllId: `UploadSelectAll${group.run?.id ?? "None"}`,
					selectAllLabel: `Select all files ${source}`,
				})}
			</section>
		);
	}

	const runNote =
		runId !== undefined && visibleItems[0] && renderRunNote?.(visibleItems[0]);

	// It sticks to the top of the content scroll area, which starts below the
	// nav. The z-index only has to beat the rows that scroll under it, so it stays
	// below the named layers of dialogs and menus.
	const toolbar = (
		<ListHeader
			className="sticky top-0 z-1"
			label={
				<span className="flex items-center gap-4 whitespace-nowrap">
					{selection.selected.length
						? `${selection.selected.length} selected`
						: pluralize(files.foundCount, "file")}
					{runId !== undefined && (
						<Link params={{ runId: String(runId) }} to="/runs/$runId">
							View run
						</Link>
					)}
				</span>
			}
		>
			{renderSelectionAction?.(
				readySelected,
				selection.clear,
				removeFromSelection,
				{ readyFiles, selectedCount: selection.selected.length },
			)}
			{selection.selected.length > 0 && canDelete && (
				<Button color="red" size="small" onClick={handleDelete}>
					Delete
				</Button>
			)}
			{controls}
		</ListHeader>
	);

	return (
		<>
			<ViewHeader title={title}>
				<ViewHeaderTitle>
					{title}{" "}
					<ViewHeaderTitleBadge>{files.foundCount}</ViewHeaderTitleBadge>
				</ViewHeaderTitle>
			</ViewHeader>

			{runId !== undefined ? null : canUpload ? (
				<>
					<UploadBar
						accept={accept}
						onDrop={handleDrop}
						hint={hint}
						regex={regex}
					/>
					{rejected.length > 0 && policy && (
						<Alert color="red" level icon={AlertCircle}>
							<span>
								<strong>
									{pluralize(rejected.length, "file")} exceeded the{" "}
									{byteSize(policy.maxUploadSize, true)} maximum upload size:
								</strong>
								<span> {rejected.join(", ")}</span>
							</span>
						</Alert>
					)}
				</>
			) : (
				<Alert color="orange" level icon={AlertCircle}>
					<span>
						<strong>You do not have permission to upload files.</strong>
						<span> Contact an administrator.</span>
					</span>
				</Alert>
			)}

			{filters}

			{files.foundCount === 0 ? (
				<ListEmpty
					description={getEmptyDescription()}
					header={controls || runId !== undefined ? toolbar : undefined}
					icon={FileUp}
					title="No files found"
				/>
			) : (
				<Pagination
					storedPage={files.page}
					currentPage={page}
					pageCount={files.pageCount}
					onPageChange={setPage}
				>
					<BoxGroup>
						{toolbar}
						{/* A control that is tabbed to stops below the sticky toolbar. */}
						<div className="[&_a]:scroll-mt-20 [&_button]:scroll-mt-20">
							{runNote && (
								<BoxGroupSection className="border-b py-2 text-gray-600 text-sm">
									{runNote}
								</BoxGroupSection>
							)}
							{files.runGroups
								? files.runGroups.map(renderRunGroup)
								: renderTable(visibleItems, {
										caption: title,
										selectAllId: "UploadSelectAll",
										selectAllLabel: "Select all files",
									})}
						</div>
					</BoxGroup>
				</Pagination>
			)}
		</>
	);
}
