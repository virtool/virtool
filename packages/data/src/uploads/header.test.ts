import { randomBytes } from "node:crypto";
import { gzipSync } from "node:zlib";
import { MemoryStorage, StorageKeyNotFoundError } from "@virtool/storage";
import { describe, expect, it } from "vitest";
import { readIlluminaHeader, UploadCorruptError } from "./header";
import { ILLUMINA_FASTQ, ILLUMINA_HEADER } from "./test/fixtures";

const KEY = "uploads/reads";

/** `ILLUMINA_FASTQ` from `bzip2 -9`. */
const BZIP2_FASTQ = Buffer.from(
	"QlpoOTFBWSZTWcvImkIAABbeAEIQQAp+cH6jBAAgAEFNpNGoGTT1B5QoAAAyZHtoPpdVW08uEO4BlMhjhDxUcyzSKMTqm14bw2l8geCMw86w1S/F3JFOFCQy8iaQgA==",
	"base64",
);

async function store(
	contents: Uint8Array,
	chunkSize = contents.byteLength,
): Promise<MemoryStorage> {
	const storage = new MemoryStorage();
	await storage.write(KEY, chunksOf(contents, chunkSize));
	return storage;
}

async function* chunksOf(
	contents: Uint8Array,
	size: number,
): AsyncIterable<Uint8Array> {
	for (let offset = 0; offset < contents.byteLength; offset += size) {
		yield contents.subarray(offset, offset + size);
	}
}

/** A backend whose `read` yields one byte at a time. */
function readByByte(contents: Uint8Array): MemoryStorage {
	const storage = new MemoryStorage();
	storage.read = () => chunksOf(contents, 1);
	return storage;
}

describe("readIlluminaHeader", () => {
	const formats: [string, Buffer][] = [
		["plain text", Buffer.from(ILLUMINA_FASTQ)],
		["gzip", gzipSync(ILLUMINA_FASTQ)],
		["bzip2", BZIP2_FASTQ],
	];

	it.each(formats)("reads %s", async (_, contents) => {
		expect(await readIlluminaHeader(await store(contents), KEY)).toEqual(
			ILLUMINA_HEADER,
		);
	});

	it.each(formats)(
		"reads %s that arrives in tiny chunks",
		async (_, contents) => {
			expect(await readIlluminaHeader(readByByte(contents), KEY)).toEqual(
				ILLUMINA_HEADER,
			);
		},
	);

	it.each<[string, Buffer]>([
		["plain text", Buffer.from(ILLUMINA_FASTQ + "ACGT\n".repeat(500_000))],
		[
			"gzip",
			gzipSync(ILLUMINA_FASTQ + randomBytes(200_000).toString("base64")),
		],
		["bzip2", Buffer.concat([BZIP2_FASTQ, Buffer.alloc(2 * 1024 * 1024)])],
	])("reads only the start of a large %s object", async (_, contents) => {
		let bytesRead = 0;
		const storage = new MemoryStorage();
		storage.read = async function* () {
			for await (const chunk of chunksOf(contents, 4096)) {
				bytesRead += chunk.byteLength;
				yield chunk;
			}
		};

		expect(await readIlluminaHeader(storage, KEY)).toEqual(ILLUMINA_HEADER);
		expect(bytesRead).toBeLessThan(contents.byteLength);
	});

	it.each([
		["a header that is not Illumina", "@SRR001666.1 071112 length=36\nACGT\n"],
		[
			"a run number too large to store",
			ILLUMINA_FASTQ.replace(":42:", ":2147483648:"),
		],
		[
			"a lane too large to store",
			ILLUMINA_FASTQ.replace(":1:1101", ":2147483648:1101"),
		],
		["an empty file", ""],
	])("returns null for %s", async (_, contents) => {
		const storage = new MemoryStorage();
		storage.read = () => chunksOf(Buffer.from(contents), 64);

		expect(await readIlluminaHeader(storage, KEY)).toBeNull();
	});

	it.each([
		["gzip", Buffer.from([0x1f, 0x8b, 0xff, 0xff, 0xff, 0xff])],
		["bzip2", Buffer.from("BZh9 this is not a bzip2 block")],
	])("throws for corrupt %s", async (_, contents) => {
		await expect(
			readIlluminaHeader(await store(contents), KEY),
		).rejects.toBeInstanceOf(UploadCorruptError);
	});

	it("throws for a missing object", async () => {
		await expect(
			readIlluminaHeader(new MemoryStorage(), KEY),
		).rejects.toBeInstanceOf(StorageKeyNotFoundError);
	});
});
