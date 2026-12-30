import { byteSize } from "@app/format";
import Badge from "@base/Badge";
import Checkbox from "@base/Checkbox";
import { IconButton, IconLink } from "@base/Icon";
import Link from "@base/Link";
import { TableActionsCell } from "@base/Table";
import Time from "@base/Time";
import UserLabel from "@base/UserLabel";
import type { RunNested, UploadState, UserNested } from "@virtool/contracts";
import { Download, RotateCw, Trash } from "lucide-react";
import type { MouseEvent, ReactNode } from "react";
import { useDeleteFile, useRetryFileProcessing } from "../queries";

export type UploadItemProps = {
	/** An extra control shown beside the delete button. */
	action?: ReactNode;
	canDelete: boolean;
	/** Whether the user can process a failed file again. */
	canRetry: boolean;
	/** Whether the file is selected. */
	checked?: boolean;

	/** When the file was created, or null for a row that predates the column */
	createdAt: Date | null;

	/** Why the file could not be processed. */
	error: string | null;

	id: number;
	name: string;
	/** Something to tell the user about the file, shown under its name. */
	note?: ReactNode;
	/** Selects the file. Omitting it hides the checkbox. */
	onSelect?: (event: MouseEvent<HTMLButtonElement>) => void;
	/** The sequencing run the file came from, or null when none was detected. */
	run: RunNested | null;

	/** Whether to show the run column. */
	showRun?: boolean;

	size: number;
	state: UploadState;

	user: UserNested | null;
};

/**
 * A file in the upload table.
 *
 * A file with no user was retrieved by Virtool rather than uploaded by anyone,
 * so its user cell says so instead of naming an account.
 */
export default function UploadItem({
	action,
	canDelete,
	canRetry,
	checked = false,
	createdAt,
	error,
	id,
	name,
	note,
	onSelect,
	run,
	showRun = false,
	size,
	state,
	user,
}: UploadItemProps) {
	const { mutate: handleDelete } = useDeleteFile();
	const { mutate: handleRetry } = useRetryFileProcessing();

	return (
		<tr>
			{onSelect && (
				<td className="w-px">
					<Checkbox
						ariaLabel={`Select ${name}`}
						checked={checked}
						id={`UploadCheckbox${id}`}
						onClick={onSelect}
					/>
				</td>
			)}
			<td className="break-all font-medium">
				{name}
				{state === "processing" && (
					<Badge className="ml-2" color="blue">
						Processing
					</Badge>
				)}
				{state === "failed" && (
					<>
						<Badge className="ml-2" color="red">
							Failed
						</Badge>
						<p className="font-normal text-gray-600 text-sm">{error}</p>
					</>
				)}
				{note && <p className="font-normal text-gray-600 text-sm">{note}</p>}
			</td>
			{showRun && (
				<td className="break-all">
					{run && (
						<Link params={{ runId: String(run.id) }} to="/runs/$runId">
							{run.name}
						</Link>
					)}
				</td>
			)}
			<td>{user === null ? "Retrieved" : <UserLabel user={user} />}</td>
			<td className="whitespace-nowrap">
				<Time time={createdAt} />
			</td>
			<td className="whitespace-nowrap">{byteSize(size, true)}</td>
			<TableActionsCell>
				{action}
				{state === "failed" && canRetry && (
					<IconButton
						ariaLabel={`Retry ${name}`}
						color="gray"
						IconComponent={RotateCw}
						tip="Retry"
						onClick={() => handleRetry({ id })}
					/>
				)}
				{state === "ready" && (
					<IconLink
						ariaLabel={`Download ${name}`}
						color="gray"
						download={name}
						href={`/uploads/${id}`}
						IconComponent={Download}
						tip="download"
					/>
				)}
				{canDelete && (
					<IconButton
						ariaLabel={`Delete ${name}`}
						color="red"
						IconComponent={Trash}
						tip="Delete"
						onClick={() => handleDelete({ id })}
					/>
				)}
			</TableActionsCell>
		</tr>
	);
}
