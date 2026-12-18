import { screen } from "@testing-library/react";
import { createFakeSampleRead } from "@tests/fake/samples";
import { createFakeUserNested } from "@tests/fake/user";
import { renderWithRouter } from "@tests/setup";
import { describe, expect, it } from "vitest";
import SampleReads from "../SampleReads";

describe("<SampleReads />", () => {
	it("should show the original file name and uploader of each read", async () => {
		const reads = [
			{ file: "plum_L001_R1.fastq.gz", username: "alice" },
			{ file: "plum_L001_R2.fastq.gz", username: "bob" },
		].map(({ file, username }, index) =>
			createFakeSampleRead({
				name: `reads_${index + 1}.fq.gz`,
				upload: {
					id: index + 1,
					name: file,
					size: 100,
					uploadedAt: new Date("2026-01-01T00:00:00Z"),
					user: createFakeUserNested({ username }),
				},
			}),
		);

		await renderWithRouter(<SampleReads reads={reads} sampleName="Plum" />);

		expect(screen.getByRole("link", { name: "Plum_1.fq.gz" })).toHaveAttribute(
			"href",
			reads[0]?.downloadUrl,
		);
		expect(screen.getByText("plum_L001_R1.fastq.gz")).toBeInTheDocument();
		expect(screen.getByText("alice")).toBeInTheDocument();
		expect(screen.getByText("plum_L001_R2.fastq.gz")).toBeInTheDocument();
		expect(screen.getByText("bob")).toBeInTheDocument();
	});

	it("should show a read that has no linked upload", async () => {
		const read = createFakeSampleRead({
			name: "reads_1.fq.gz",
			size: 1000,
			upload: null,
		});

		await renderWithRouter(<SampleReads reads={[read]} sampleName="Plum" />);

		expect(
			screen.getByRole("link", { name: "Plum_1.fq.gz" }),
		).toBeInTheDocument();
		expect(screen.getByText("1.0 KB")).toBeInTheDocument();
		expect(screen.queryByText(/uploaded/i)).toBeNull();
	});
});
