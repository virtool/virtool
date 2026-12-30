import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createFakeUserNested } from "@tests/fake/user";
import { uploadServerFnMocks } from "@tests/server-fn/uploads";
import { renderWithProviders } from "@tests/setup";
import { beforeEach, describe, expect, it, vi } from "vitest";
import UploadItem, { type UploadItemProps } from "../UploadItem.js";

vi.mock("@administration/utils.ts");

// A row is a `<tr>`, which only renders inside a table.
function renderItem(props: UploadItemProps) {
	return renderWithProviders(
		<table>
			<tbody>
				<UploadItem {...props} />
			</tbody>
		</table>,
	);
}

describe("<UploadItem />", () => {
	let props: UploadItemProps;

	beforeEach(() => {
		props = {
			canDelete: true,
			canRetry: true,
			createdAt: new Date("2018-02-14T17:12:00.000000Z"),
			error: null,
			id: 1,
			name: "foo.fa",
			run: null,
			size: 10,
			state: "ready",
			user: { id: 1, username: "bill", kind: "human" },
		};
	});

	it("should render the file with a download link named after it", () => {
		const user = createFakeUserNested({ id: 1, username: "bill" });
		renderItem({ ...props, user });

		expect(
			screen.getByRole("cell", { name: user.username }),
		).toBeInTheDocument();
		expect(screen.getByRole("cell", { name: props.name })).toBeInTheDocument();
		expect(screen.getByText("10.0 B")).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: `Delete ${props.name}` }),
		).toBeInTheDocument();

		const link = screen.getByRole("link", { name: `Download ${props.name}` });

		expect(link).toHaveAttribute("href", `/uploads/${props.id}`);
		expect(link).toHaveAttribute("download", props.name);
	});

	it("should name the file as retrieved when [user=null]", () => {
		props.user = null;

		renderItem(props);

		expect(screen.getByRole("cell", { name: "Retrieved" })).toBeInTheDocument();
		expect(screen.getByRole("cell", { name: props.name })).toBeInTheDocument();
		expect(screen.getByText("10.0 B")).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: `Delete ${props.name}` }),
		).toBeInTheDocument();
	});

	// Downloading is not gated on the delete permission — every signed-in user
	// can already list the files.
	it("should render the download link when [canDelete=false]", () => {
		props.canDelete = false;

		renderItem(props);

		expect(
			screen.getByRole("link", { name: `Download ${props.name}` }),
		).toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: `Delete ${props.name}` }),
		).not.toBeInTheDocument();
	});

	it("should not offer a processing file for download", () => {
		renderItem({ ...props, state: "processing" });

		expect(screen.getByText("Processing")).toBeInTheDocument();
		expect(
			screen.queryByRole("link", { name: `Download ${props.name}` }),
		).not.toBeInTheDocument();
	});

	it("should show why a file failed and process it again on retry", async () => {
		uploadServerFnMocks.retryUploadProcessingFn.mockResolvedValue(null);
		renderItem({ ...props, error: "The file is damaged.", state: "failed" });

		expect(screen.getByText("The file is damaged.")).toBeInTheDocument();

		await userEvent.click(
			screen.getByRole("button", { name: `Retry ${props.name}` }),
		);

		await waitFor(() => {
			expect(uploadServerFnMocks.retryUploadProcessingFn).toHaveBeenCalledWith({
				data: { id: props.id },
			});
		});
	});

	it("should not offer a retry when [canRetry=false]", () => {
		renderItem({ ...props, canRetry: false, error: "x", state: "failed" });

		expect(
			screen.queryByRole("button", { name: `Retry ${props.name}` }),
		).not.toBeInTheDocument();
	});

	it("should delete the file when trash icon clicked", async () => {
		uploadServerFnMocks.deleteUploadFn.mockResolvedValue(null);
		renderItem(props);

		await userEvent.click(
			screen.getByRole("button", { name: `Delete ${props.name}` }),
		);

		await waitFor(() => {
			expect(uploadServerFnMocks.deleteUploadFn).toHaveBeenCalledWith({
				data: { id: props.id },
			});
		});
	});
});
