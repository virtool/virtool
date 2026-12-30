import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it, onTestFinished } from "vitest";
import type { StorageConfig } from "./config";
import { createStorageBackend } from "./factory";

/** Serve an object whose body stops after its first bytes. */
async function serveStalledObject() {
	let resolve: () => void;
	const closed = new Promise<void>((settle) => {
		resolve = settle;
	});
	const server = createServer((_, response) => {
		response.on("close", () => resolve());
		response.writeHead(200, {
			"content-length": "1000",
			etag: '"etag"',
			"last-modified": new Date(0).toUTCString(),
		});
		response.write("ACGT");
	});
	await new Promise<void>((listening) => {
		server.listen(0, "127.0.0.1", listening);
	});
	onTestFinished(() => {
		server.closeAllConnections();
		server.close();
	});

	return {
		closed,
		endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
	};
}

it.each<[string, (endpoint: string) => StorageConfig]>([
	[
		"S3",
		(endpoint) => ({
			kind: "s3",
			accessKeyId: "id",
			bucket: "virtool",
			endpoint,
			region: "us-east-1",
			secretAccessKey: "secret",
		}),
	],
	[
		"Azure",
		(endpoint) => ({
			kind: "azure",
			accessKey: Buffer.from("key").toString("base64"),
			account: "virtool",
			container: "virtool",
			endpoint: `${endpoint}/virtool`,
		}),
	],
])(
	"closes the connection when a stalled %s read is aborted",
	async (_, getConfig) => {
		const { closed, endpoint } = await serveStalledObject();
		const storage = createStorageBackend(getConfig(endpoint));
		const controller = new AbortController();
		const chunks: string[] = [];

		await expect(
			(async () => {
				for await (const chunk of storage.read("reads.fq", {
					signal: controller.signal,
				})) {
					chunks.push(Buffer.from(chunk).toString());
					controller.abort();
				}
			})(),
		).rejects.toThrow();

		expect(chunks).toEqual(["ACGT"]);
		await closed;
	},
);
