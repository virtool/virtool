import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeClientEventStream } from "./test/listen";

vi.mock("../logger", () => ({
	logger: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

const { createEventStreamBody, MAX_QUEUED_FRAMES } = await import("./stream");

const HEARTBEAT_MS = 1_000;
const PING = ": ping\n\n";

function open(
	options: {
		watch?: (close: () => void) => () => void;
		aborted?: boolean;
		stallClose?: boolean;
	} = {},
) {
	const source = createFakeClientEventStream({
		stallClose: options.stallClose,
	});
	const abort = new AbortController();
	if (options.aborted) {
		abort.abort();
	}
	const body = createEventStreamBody({
		source,
		userId: 1,
		signal: abort.signal,
		heartbeatMs: HEARTBEAT_MS,
		watch: options.watch ?? (() => () => {}),
	});
	const reader = body.getReader();
	const decoder = new TextDecoder();

	async function read(): Promise<string | null> {
		const { value, done } = await reader.read();
		return done ? null : decoder.decode(value);
	}

	return { source, abort, reader, read };
}

describe("createEventStreamBody", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("sends a heartbeat while the stream is idle", async () => {
		const { read } = open();

		expect(await read()).toBe(": connected\n\n");

		await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
		expect(await read()).toBe(PING);

		await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
		expect(await read()).toBe(PING);
	});

	it("writes each heartbeat and event as a whole frame", async () => {
		const { source, read } = open();
		await read();

		source.push({ domain: "labels", resource_id: 4, operation: "update" });
		await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
		source.push({ domain: "labels", resource_id: 5, operation: "delete" });
		await vi.advanceTimersByTimeAsync(0);

		const chunks = [await read(), await read(), await read()];

		expect(chunks).toEqual([
			`data: ${JSON.stringify({ domain: "labels", operation: "update", id: 4 })}\n\n`,
			PING,
			`data: ${JSON.stringify({ domain: "labels", operation: "delete", id: 5 })}\n\n`,
		]);
	});

	it("stops the heartbeat when the client disconnects", async () => {
		const stopWatch = vi.fn();
		const { source, abort, read } = open({ watch: () => stopWatch });
		await read();

		abort.abort();
		await vi.advanceTimersByTimeAsync(0);

		expect(source.closed()).toBe(true);
		expect(stopWatch).toHaveBeenCalledOnce();
		expect(vi.getTimerCount()).toBe(0);
		expect(await read()).toBeNull();
	});

	it("stops the heartbeat when the consumer cancels the body", async () => {
		const { source, reader, read } = open();
		await read();

		await reader.cancel();
		await vi.advanceTimersByTimeAsync(0);

		expect(source.closed()).toBe(true);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("closes the stream when the watch fires", async () => {
		let fire: () => void = () => {};
		const { source, read } = open({
			watch: (close) => {
				fire = close;
				return () => {};
			},
		});
		await read();

		fire();
		await vi.advanceTimersByTimeAsync(0);

		expect(source.closed()).toBe(true);
		expect(vi.getTimerCount()).toBe(0);
		expect(await read()).toBeNull();
	});

	it("closes the stream when the signal is already aborted", async () => {
		const watch = vi.fn(() => () => {});
		const { source, read } = open({ watch, aborted: true });

		expect(await read()).toBeNull();
		expect(source.closed()).toBe(true);
		expect(watch).not.toHaveBeenCalled();
		expect(vi.getTimerCount()).toBe(0);
	});

	it("closes the stream when the source ends", async () => {
		const stopWatch = vi.fn();
		const { source, read } = open({ watch: () => stopWatch });
		await read();

		source.end();
		await vi.advanceTimersByTimeAsync(0);

		expect(source.closed()).toBe(true);
		expect(stopWatch).toHaveBeenCalledOnce();
		expect(vi.getTimerCount()).toBe(0);
		expect(await read()).toBeNull();
	});

	it("closes the stream when a write fails", async () => {
		const stopWatch = vi.fn();
		const { source, read } = open({ watch: () => stopWatch });
		await read();

		const enqueue = vi
			.spyOn(ReadableStreamDefaultController.prototype, "enqueue")
			.mockImplementationOnce(() => {
				throw new TypeError("Invalid state: Controller is already closed");
			});

		try {
			await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
		} finally {
			enqueue.mockRestore();
		}

		expect(source.closed()).toBe(true);
		expect(stopWatch).toHaveBeenCalledOnce();
		expect(vi.getTimerCount()).toBe(0);
		expect(await read()).toBeNull();
	});

	it("closes the body before the source finishes its close", async () => {
		const { source, abort, read } = open({ stallClose: true });
		await read();

		abort.abort();
		await vi.advanceTimersByTimeAsync(0);

		expect(source.closed()).toBe(true);
		expect(vi.getTimerCount()).toBe(0);
		expect(await read()).toBeNull();
	});

	it("closes the stream when the consumer stops reading", async () => {
		const stopWatch = vi.fn();
		const { source } = open({ watch: () => stopWatch });

		// The `: connected` frame is in the queue, so one heartbeat less than
		// the limit fills it.
		await vi.advanceTimersByTimeAsync(HEARTBEAT_MS * (MAX_QUEUED_FRAMES - 1));
		expect(source.closed()).toBe(false);

		await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);

		expect(source.closed()).toBe(true);
		expect(stopWatch).toHaveBeenCalledOnce();
		expect(vi.getTimerCount()).toBe(0);
	});
});
