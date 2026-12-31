import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createFakeAccount } from "@tests/fake/account";
import { createFakeFile } from "@tests/fake/files";
import { mockFindUploads, uploadServerFnMocks } from "@tests/server-fn/uploads";
import { mockGetAccount } from "@tests/server-fn/users";
import { renderWithRouter } from "@tests/setup";
import { upload } from "@uploads/uploader";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FileManager, type FileManagerProps } from "../FileManager";

vi.mock("@uploads/uploader");

type PersistentSelectionActionProps = {
	clear: () => void;
	selectedCount: number;
};

function PersistentSelectionAction({
	clear,
	selectedCount,
}: PersistentSelectionActionProps) {
	const [draft, setDraft] = useState("");

	if (selectedCount === 0 && !draft) {
		return null;
	}

	return (
		<>
			<input
				aria-label="Draft name"
				value={draft}
				onChange={(event) => setDraft(event.target.value)}
			/>
			<button onClick={clear} type="button">
				Clear selection
			</button>
		</>
	);
}

describe("<FileManager>", () => {
	let props: FileManagerProps;
	let path: string;

	afterEach(() => {
		vi.restoreAllMocks();
	});

	beforeEach(() => {
		props = {
			accept: {
				"application/gzip": [".fasta.gz", ".fa.gz", ".fastq.gz", ".fq.gz"],
			},
			fileType: "reads",
		};
		path = "/samples/uploads?page=1";
	});

	it("should show the hint and upload only the files the regex accepts", async () => {
		mockGetAccount(
			createFakeAccount({
				administratorRole: null,
				permissions: {
					create_ref: false,
					create_sample: false,
					modify_hmm: false,
					modify_subtraction: false,
					remove_file: false,
					upload_file: true,
				},
			}),
		);
		mockFindUploads([createFakeFile({ name: "subtraction.fq.gz" })]);

		await renderWithRouter(
			<FileManager
				{...props}
				hint="Supports plain or gzipped FASTA"
				regex={/.(?:fa|fasta)(?:.gz|.gzip)?$/}
			/>,
			path,
		);

		expect(
			await screen.findByText("Drag files here to upload"),
		).toBeInTheDocument();
		expect(
			screen.getByText("Supports plain or gzipped FASTA"),
		).toBeInTheDocument();
		expect(screen.getByText("subtraction.fq.gz")).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "Browse Files" }),
		).toBeInTheDocument();

		const invalidFile = new File(["test"], "test_invalid_file.gz", {
			type: "application/gzip",
		});
		const validFile = new File(["test"], "test_valid_file.fa.gz", {
			type: "application/gzip",
		});

		await userEvent.upload(await screen.findByLabelText("Upload file"), [
			invalidFile,
			validFile,
		]);

		await waitFor(() => {
			expect(upload).toHaveBeenCalledTimes(1);
			expect(upload).toHaveBeenCalledWith(validFile, props.fileType);
		});
	});

	it("should hide upload bar if user lacks permission", async () => {
		mockGetAccount(createFakeAccount({ administratorRole: null }));
		mockFindUploads([createFakeFile({ name: "subtraction.fq.gz" })]);

		await renderWithRouter(<FileManager {...props} />, path);

		expect(
			await screen.findByText("You do not have permission to upload files."),
		).toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: "Upload" }),
		).not.toBeInTheDocument();
	});

	describe("table", () => {
		it("should label every column, including the ones with no visible header", async () => {
			mockGetAccount(createFakeAccount({ administratorRole: "full" }));
			mockFindUploads([createFakeFile({ name: "one.fq.gz" })]);

			await renderWithRouter(<FileManager {...props} />, path);

			const headers = await screen.findAllByRole("columnheader");

			expect(headers.map((header) => header.textContent)).toEqual([
				"Select",
				"Name",
				"User",
				"Created",
				"Size",
				"Actions",
			]);
		});

		it("should sort by an unsorted column ascending", async () => {
			const setSort = vi.fn();

			mockGetAccount(createFakeAccount({ administratorRole: "full" }));
			mockFindUploads([createFakeFile({ name: "one.fq.gz" })]);

			await renderWithRouter(
				<FileManager {...props} setSort={setSort} />,
				path,
			);

			await userEvent.click(
				await screen.findByRole("button", { name: "Name" }),
			);

			expect(setSort).toHaveBeenCalledWith("name", "ascending");
		});

		it("should request the sorted column from the server", async () => {
			mockGetAccount(createFakeAccount({ administratorRole: "full" }));
			const findUploads = mockFindUploads([
				createFakeFile({ name: "one.fq.gz" }),
			]);

			await renderWithRouter(
				<FileManager {...props} direction="ascending" sort="size" />,
				path,
			);

			await waitFor(() => {
				expect(findUploads).toHaveBeenCalledWith({
					data: expect.objectContaining({
						direction: "ascending",
						sort: "size",
					}),
				});
			});
		});

		it("should request the default order when no column is sorted by", async () => {
			mockGetAccount(createFakeAccount({ administratorRole: "full" }));
			const findUploads = mockFindUploads([
				createFakeFile({ name: "one.fq.gz" }),
			]);

			await renderWithRouter(<FileManager {...props} />, path);

			await waitFor(() => {
				expect(findUploads).toHaveBeenCalledWith({
					data: expect.objectContaining({
						sort: undefined,
						direction: "descending",
					}),
				});
			});
		});
	});

	describe("selection", () => {
		const noDeletePermissions = {
			create_ref: false,
			create_sample: true,
			modify_hmm: false,
			modify_subtraction: false,
			remove_file: false,
			upload_file: true,
		};

		it("should hide the checkboxes when the account can neither delete nor act on a selection", async () => {
			mockGetAccount(
				createFakeAccount({
					administratorRole: null,
					permissions: noDeletePermissions,
				}),
			);
			mockFindUploads([createFakeFile({ name: "one.fq.gz" })]);

			await renderWithRouter(<FileManager {...props} />, path);

			expect(await screen.findByText("one.fq.gz")).toBeInTheDocument();
			expect(
				screen.queryByRole("checkbox", { name: "Select all files" }),
			).not.toBeInTheDocument();
			expect(
				screen.queryByRole("checkbox", { name: "Select one.fq.gz" }),
			).not.toBeInTheDocument();
		});

		it("should show the checkboxes for a selection action even when the account can't delete", async () => {
			mockGetAccount(
				createFakeAccount({
					administratorRole: null,
					permissions: noDeletePermissions,
				}),
			);
			mockFindUploads([createFakeFile({ name: "one.fq.gz" })]);

			await renderWithRouter(
				<FileManager
					{...props}
					renderSelectionAction={(selected) => (
						<button type="button">Create {selected.length}</button>
					)}
				/>,
				path,
			);

			await userEvent.click(
				await screen.findByRole("checkbox", { name: "Select one.fq.gz" }),
			);

			expect(
				screen.getByRole("button", { name: "Create 1" }),
			).toBeInTheDocument();
			expect(
				screen.queryByRole("button", { name: "Delete" }),
			).not.toBeInTheDocument();
		});

		it("should pass the selection and a way to clear it to the selection action", async () => {
			const first = createFakeFile({ name: "one.fq.gz" });
			const second = createFakeFile({ name: "two.fq.gz" });

			mockGetAccount(createFakeAccount({ administratorRole: "full" }));
			mockFindUploads([first, second]);

			await renderWithRouter(
				<FileManager
					{...props}
					renderSelectionAction={(selected, clear) => (
						<button onClick={clear} type="button">
							Create {selected.map((item) => item.name).join(", ")}
						</button>
					)}
				/>,
				path,
			);

			await userEvent.click(
				await screen.findByRole("checkbox", { name: "Select one.fq.gz" }),
			);
			await userEvent.click(
				screen.getByRole("checkbox", { name: "Select two.fq.gz" }),
			);

			await userEvent.click(
				screen.getByRole("button", { name: "Create one.fq.gz, two.fq.gz" }),
			);

			expect(screen.getByText("2 files")).toBeInTheDocument();
			expect(screen.queryByText("2 selected")).not.toBeInTheDocument();
		});

		it("should keep a selection action mounted after its selection is cleared", async () => {
			mockGetAccount(createFakeAccount({ administratorRole: "full" }));
			mockFindUploads([createFakeFile({ name: "one.fq.gz" })]);

			await renderWithRouter(
				<FileManager
					{...props}
					renderSelectionAction={(selected, clear) => (
						<PersistentSelectionAction
							clear={clear}
							selectedCount={selected.length}
						/>
					)}
				/>,
				path,
			);

			await userEvent.click(
				await screen.findByRole("checkbox", { name: "Select one.fq.gz" }),
			);
			await userEvent.type(screen.getByLabelText("Draft name"), "My draft");
			await userEvent.click(
				screen.getByRole("button", { name: "Clear selection" }),
			);

			expect(screen.getByLabelText("Draft name")).toHaveValue("My draft");
			expect(screen.getByText("1 file")).toBeInTheDocument();
		});

		it("should let a selection action remove only completed items", async () => {
			const first = createFakeFile({ name: "one.fq.gz" });
			const second = createFakeFile({ name: "two.fq.gz" });
			mockGetAccount(createFakeAccount({ administratorRole: "full" }));
			mockFindUploads([first, second]);

			await renderWithRouter(
				<FileManager
					{...props}
					renderSelectionAction={(selected, _clear, remove) =>
						selected.length > 1 ? (
							<button onClick={() => remove([first])} type="button">
								Remove completed
							</button>
						) : null
					}
				/>,
				path,
			);

			const firstCheckbox = await screen.findByRole("checkbox", {
				name: "Select one.fq.gz",
			});
			const secondCheckbox = screen.getByRole("checkbox", {
				name: "Select two.fq.gz",
			});
			await userEvent.click(firstCheckbox);
			await userEvent.click(secondCheckbox);
			await userEvent.click(
				screen.getByRole("button", { name: "Remove completed" }),
			);

			expect(firstCheckbox).not.toBeChecked();
			expect(secondCheckbox).toBeChecked();
			expect(screen.getByText("1 selected")).toBeInTheDocument();
		});

		it("should delete every selected file", async () => {
			const first = createFakeFile({ name: "one.fq.gz" });
			const second = createFakeFile({ name: "two.fq.gz" });
			const unselected = createFakeFile({ name: "three.fq.gz" });
			const files = [first, second, unselected];

			mockGetAccount(createFakeAccount({ administratorRole: "full" }));
			mockFindUploads(files);
			uploadServerFnMocks.deleteUploadFn.mockResolvedValue(null);

			await renderWithRouter(<FileManager {...props} />, path);

			expect(await screen.findByText("3 files")).toBeInTheDocument();

			await userEvent.click(
				screen.getByRole("checkbox", { name: "Select one.fq.gz" }),
			);
			await userEvent.click(
				screen.getByRole("checkbox", { name: "Select two.fq.gz" }),
			);

			expect(screen.getByText("2 selected")).toBeInTheDocument();

			await userEvent.click(screen.getByRole("button", { name: "Delete" }));

			await waitFor(() => {
				expect(uploadServerFnMocks.deleteUploadFn).toHaveBeenCalledWith({
					data: { id: first.id },
				});
				expect(uploadServerFnMocks.deleteUploadFn).toHaveBeenCalledWith({
					data: { id: second.id },
				});
			});

			expect(uploadServerFnMocks.deleteUploadFn).not.toHaveBeenCalledWith({
				data: { id: unselected.id },
			});
		});

		it("should select and deselect every file on the page", async () => {
			const files = [
				createFakeFile({ name: "one.fq.gz" }),
				createFakeFile({ name: "two.fq.gz" }),
			];

			mockGetAccount(createFakeAccount({ administratorRole: "full" }));
			mockFindUploads(files);

			await renderWithRouter(<FileManager {...props} />, path);

			const selectAll = await screen.findByRole("checkbox", {
				name: "Select all files",
			});

			await userEvent.click(selectAll);
			expect(screen.getByText("2 selected")).toBeInTheDocument();

			await userEvent.click(selectAll);
			expect(screen.getByText("2 files")).toBeInTheDocument();
			expect(
				screen.queryByRole("button", { name: "Delete" }),
			).not.toBeInTheDocument();
		});
	});

	describe("runs", () => {
		const instrument = { id: 3, name: "Hall MiSeq", serial: "M1" };
		const spring = { id: 5, name: "Spring" };
		const autumn = { id: 4, name: "Autumn" };

		const files = [
			createFakeFile({ name: "spring_1.fq.gz", run: spring }),
			createFakeFile({ name: "spring_2.fq.gz", run: spring }),
			createFakeFile({ name: "autumn_1.fq.gz", run: autumn }),
			createFakeFile({ name: "autumn_2.fq.gz", run: autumn }),
			createFakeFile({ name: "other.fq.gz" }),
		];

		beforeEach(() => {
			mockGetAccount(createFakeAccount({ administratorRole: "full" }));
			mockFindUploads(files, [
				{ fileCount: 30, instrument, run: spring },
				{ fileCount: 2, instrument, run: autumn },
				{ fileCount: 1, instrument: null, run: null },
			]);
		});

		function getCheckedFiles() {
			return files
				.filter(
					({ name }) =>
						screen
							.getByRole("checkbox", { name: `Select ${name}` })
							.getAttribute("aria-checked") === "true",
				)
				.map(({ name }) => name);
		}

		it("should show a table and heading for each run", async () => {
			await renderWithRouter(<FileManager {...props} groupByRun />, path);

			const link = await screen.findByRole("link", { name: "Spring" });
			expect(link).toHaveAttribute("href", "/runs/5");

			const headings = screen.getAllByRole("heading", { level: 2 });
			expect(
				headings.map((heading) => heading.parentElement?.textContent),
			).toEqual([
				"SpringHall MiSeq30 files",
				"AutumnHall MiSeq2 files",
				"No run detected1 file",
			]);

			const table = screen.getByRole("table", {
				name: "Read Files from Autumn",
			});
			expect(within(table).getByText("autumn_1.fq.gz")).toBeInTheDocument();
			expect(
				within(table).queryByText("spring_1.fq.gz"),
			).not.toBeInTheDocument();
			expect(
				within(
					screen.getByRole("table", {
						name: "Read Files with no run detected",
					}),
				).getByText("other.fq.gz"),
			).toBeInTheDocument();
		});

		it("should select all files of one run into a shared selection", async () => {
			await renderWithRouter(<FileManager {...props} groupByRun />, path);

			await userEvent.click(
				await screen.findByRole("checkbox", {
					name: "Select all files from Autumn",
				}),
			);
			expect(getCheckedFiles()).toEqual(["autumn_1.fq.gz", "autumn_2.fq.gz"]);

			await userEvent.click(
				screen.getByRole("checkbox", {
					name: "Select all files with no run detected",
				}),
			);
			expect(screen.getByText("3 selected")).toBeInTheDocument();
			expect(screen.getAllByRole("button", { name: "Delete" })).toHaveLength(1);
			expect(
				screen.getByRole("checkbox", { name: "Select all files from Spring" }),
			).not.toBeChecked();
		});

		it("should extend a shift-click selection across runs", async () => {
			const user = userEvent.setup();
			await renderWithRouter(<FileManager {...props} groupByRun />, path);

			await user.click(
				await screen.findByRole("checkbox", { name: "Select spring_2.fq.gz" }),
			);
			await user.keyboard("{Shift>}");
			await user.click(
				screen.getByRole("checkbox", { name: "Select autumn_2.fq.gz" }),
			);
			await user.keyboard("{/Shift}");

			expect(getCheckedFiles()).toEqual([
				"spring_2.fq.gz",
				"autumn_1.fq.gz",
				"autumn_2.fq.gz",
			]);
		});

		it("should pass every ready file on the page to the row renderers", async () => {
			const renderItemNote = vi.fn();

			await renderWithRouter(
				<FileManager {...props} groupByRun renderItemNote={renderItemNote} />,
				path,
			);
			await screen.findByRole("link", { name: "Spring" });

			expect(renderItemNote).toHaveBeenCalledWith(files[2], files, true);
			expect(renderItemNote).toHaveBeenCalledWith(files[4], files, false);
		});

		it("should show the remark about a run once in its heading", async () => {
			await renderWithRouter(
				<FileManager
					{...props}
					groupByRun
					renderRunNote={(upload) =>
						upload.run?.id === autumn.id ? "Autumn is closed" : null
					}
				/>,
				path,
			);

			expect(
				(await screen.findByText("Autumn is closed")).closest("header"),
			).toHaveTextContent("AutumnHall MiSeq2 filesAutumn is closed");
		});

		it("should show the files of one run in one table with a link to the run", async () => {
			mockFindUploads(files.slice(0, 2));

			await renderWithRouter(
				<FileManager
					{...props}
					renderRunNote={() => "Spring is closed"}
					runId={spring.id}
				/>,
				path,
			);

			expect(
				await screen.findByRole("link", { name: "View run" }),
			).toHaveAttribute("href", "/runs/5");
			expect(
				screen.getByRole("table", { name: "Read Files" }),
			).toBeInTheDocument();
			expect(screen.queryByRole("heading", { level: 2 })).toBeNull();
			expect(screen.getByText("Spring is closed")).toBeInTheDocument();
		});

		it("should link to the run when it has no unused files", async () => {
			mockFindUploads([]);

			await renderWithRouter(
				<FileManager {...props} runId={spring.id} />,
				path,
			);

			expect(
				await screen.findByRole("link", { name: "View run" }),
			).toHaveAttribute("href", "/runs/5");
			expect(screen.getByText("No files found")).toBeInTheDocument();
		});

		it.each(["full", null] as const)(
			"should not offer uploads in the list of one run to the role %s",
			async (administratorRole) => {
				mockGetAccount(createFakeAccount({ administratorRole }));

				await renderWithRouter(
					<FileManager {...props} runId={spring.id} />,
					path,
				);

				await screen.findByRole("link", { name: "View run" });
				expect(screen.queryByLabelText("Upload file")).not.toBeInTheDocument();
				expect(
					screen.queryByText("You do not have permission to upload files."),
				).not.toBeInTheDocument();
			},
		);
	});
});
