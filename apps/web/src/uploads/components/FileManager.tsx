import { useFetchAccount } from "@account/account";
import { checkAdminRoleOrPermissionsFromAccount } from "@administration/utils";
import { byteSize, pluralize } from "@app/format";
import { DEFAULT_PER_PAGE } from "@app/pagination";
import Alert from "@base/Alert";
import { BoxGroup, BoxGroupTable } from "@base/Box";
import Button from "@base/Button";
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

	/* Controls for the view of the list, shown above it. */
	controls?: ReactNode;

	/* The direction the sorted column is ordered in. */
	direction?: SortDirection;

	/* The type of file accepted. */
	fileType: UploadType;

	/* Breaks the list into a table for each run. Ignored when `runId` is given. */
	groupByRun?: boolean;

	/* A note shown under the upload prompt, describing the accepted file types. */
	hint?: ReactNode;

	page?: number;

	/* A regular expression to validate file names. */
	regex?: RegExp;

	/* Renders a remark under the name of a ready file, given the file and the
	   other ready files listed with it. */
	renderItemNote?: (upload: Upload, uploads: Upload[]) => ReactNode;

	/* Renders an extra control on each ready file item, given the file and the
	   other ready files listed with it. */
	renderItemAction?: (upload: Upload, uploads: Upload[]) => ReactNode;

	/* Renders a control acting on the ready files in the selection. The renderer stays mounted
	   while the list is mounted so it can preserve an in-progress action. */
	renderSelectionAction?: (
		selected: Upload[],
		clear: () => void,
		remove: (uploads: Upload[]) => void,
		context: SelectionContext,
	) => ReactNode;

	/* Limits the list to the files of one run, shown under its heading. */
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
	groupByRun = false,
	hint,
	page = 1,
	regex,
	renderItemAction,
	renderItemNote,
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
									? renderItemNote?.(item, readyFiles)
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

	return (
		<>
			<ViewHeader title={title}>
				<ViewHeaderTitle>
					{title}{" "}
					<ViewHeaderTitleBadge>{files.foundCount}</ViewHeaderTitleBadge>
				</ViewHeaderTitle>
			</ViewHeader>

			{canUpload ? (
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

			{controls}

			{files.foundCount === 0 ? (
				<ListEmpty
					description={getEmptyDescription()}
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
						<ListHeader
							label={
								selection.selected.length
									? `${selection.selected.length} selected`
									: pluralize(files.foundCount, "file")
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
						</ListHeader>
						{!files.runGroups &&
							renderTable(visibleItems, {
								caption: title,
								selectAllId: "UploadSelectAll",
								selectAllLabel: "Select all files",
							})}
					</BoxGroup>
					{files.runGroups?.map((group) => {
						const source = group.run
							? `from ${group.run.name}`
							: "with no run detected";

						return (
							<section key={group.run?.id ?? "none"}>
								<RunGroupHeader group={group} />
								<BoxGroup>
									{renderTable(
										visibleItems.filter(
											(item) => item.run?.id === group.run?.id,
										),
										{
											caption: `${title} ${source}`,
											selectAllId: `UploadSelectAll${group.run?.id ?? "None"}`,
											selectAllLabel: `Select all files ${source}`,
										},
									)}
								</BoxGroup>
							</section>
						);
					})}
				</Pagination>
			)}
		</>
	);
}
