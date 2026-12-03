import { logger } from "../logger";
import { eventToSseMessage, isEventForUser } from "./broadcast";
import type { ClientEventStream } from "./listen";

/**
 * The number of frames that can wait for the consumer before the body closes.
 *
 * A consumer that reads drains the queue almost immediately, so only a client
 * that stopped reading can reach this limit. The value is the same as the limit
 * on events that the listener buffers. The client reconnects and fetches again,
 * which costs less than an unlimited queue of old frames.
 */
export const MAX_QUEUED_FRAMES = 1000;

/** Options for building the body of one `/events` response. */
export type EventStreamOptions = {
	/** Client events to deliver. The body closes it when the stream ends. */
	source: ClientEventStream;

	/** The user who opened the stream. */
	userId: number;

	/** Aborts when the client disconnects. */
	signal: AbortSignal;

	/** Milliseconds between heartbeat comments on an open stream. */
	heartbeatMs: number;

	/**
	 * Start a watch that calls `close` to end the stream early. Returns a
	 * function that stops the watch.
	 */
	watch: (close: () => void) => () => void;
};

/**
 * Build the body of an SSE response that delivers client events to one user.
 *
 * Proxies close a connection that stays idle for longer than their timeout, so
 * the body sends a comment frame every `heartbeatMs`. Every frame, heartbeat or
 * event, goes out as a single `enqueue`, so a heartbeat never lands inside an
 * event and each frame reaches the runtime as soon as it is written.
 *
 * A consumer that stops reading does not make a write fail: the frames wait in
 * the queue of the body. When `MAX_QUEUED_FRAMES` frames wait, the body closes
 * and writes no more.
 *
 * A disconnect, a stalled consumer, a write that throws, the watch, or the end
 * of `source` all run the same teardown: it stops the heartbeat and the watch,
 * closes the body, and closes `source`. No timer outlives the stream. The body
 * closes first, so the client sees the end of the stream while `source` still
 * releases its database subscription.
 */
export function createEventStreamBody({
	source,
	userId,
	signal,
	heartbeatMs,
	watch,
}: EventStreamOptions): ReadableStream<Uint8Array> {
	const encoder = new TextEncoder();

	let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
	let stopWatch: (() => void) | null = null;
	let closed = false;

	function stopTimers(): void {
		if (heartbeatTimer) {
			clearInterval(heartbeatTimer);
			heartbeatTimer = null;
		}
		stopWatch?.();
		stopWatch = null;
	}

	async function closeSource(): Promise<void> {
		try {
			await source.close();
		} catch (err) {
			logger.warn({ err }, "failed to close sse event source");
		}
	}

	return new ReadableStream<Uint8Array>(
		{
			async start(controller) {
				async function close(): Promise<void> {
					if (closed) {
						return;
					}
					closed = true;
					stopTimers();
					try {
						controller.close();
					} catch {
						// The consumer already cancelled the body.
					}
					await closeSource();
				}

				function send(frame: string): void {
					if (closed) {
						return;
					}
					if (controller.desiredSize !== null && controller.desiredSize <= 0) {
						logger.warn(
							{ max: MAX_QUEUED_FRAMES, userId },
							"sse consumer stalled; closing stream",
						);
						void close();
						return;
					}
					try {
						controller.enqueue(encoder.encode(frame));
					} catch (err) {
						logger.debug({ err }, "sse write failed; closing stream");
						void close();
					}
				}

				if (signal.aborted) {
					await close();
					return;
				}

				signal.addEventListener("abort", () => void close(), { once: true });

				send(": connected\n\n");

				if (closed) {
					return;
				}

				try {
					heartbeatTimer = setInterval(() => {
						send(": ping\n\n");
					}, heartbeatMs);

					stopWatch = watch(() => void close());

					for await (const event of source.events) {
						if (closed) {
							break;
						}

						if (!isEventForUser(event, userId)) {
							continue;
						}

						let frame: string;
						try {
							frame = `data: ${JSON.stringify(eventToSseMessage(event))}\n\n`;
						} catch (err) {
							logger.warn({ err, event }, "failed to deliver sse message");
							continue;
						}

						send(frame);
					}
				} catch (err) {
					logger.warn({ err }, "sse stream errored");
				} finally {
					// A teardown that started before the timers were set did not
					// stop them, and `close` does not run again.
					stopTimers();
					await close();
				}
			},
			async cancel() {
				if (closed) {
					return;
				}
				closed = true;
				stopTimers();
				await closeSource();
			},
		},
		// One frame is one chunk, so `desiredSize` counts the frames that can
		// still wait.
		new CountQueuingStrategy({ highWaterMark: MAX_QUEUED_FRAMES }),
	);
}
