import type { ClientEvent } from "@virtool/data/events/channel";
import type { ClientEventStream } from "../listen";

/** A client event stream that a test drives by hand. */
type FakeClientEventStream = ClientEventStream & {
	/** Deliver one event to the consumer. */
	push: (event: ClientEvent) => void;

	/** End the events without a call to `close`, as the listener does on overflow. */
	end: () => void;

	/** Whether the consumer called `close`. */
	closed: () => boolean;
};

/** Options for a fake client event stream. */
type FakeClientEventStreamOptions = {
	/** Make `close` end the events but never settle, as a slow database does. */
	stallClose?: boolean;
};

/**
 * Create a stand-in for the Postgres client event listener.
 *
 * It opens no database connection. Events arrive only when the test calls
 * `push`, in the order of the calls. The events end when the test calls `end`
 * or the consumer calls `close`. Only `close` makes `closed()` return `true`,
 * so a test can assert that the consumer released the stream.
 */
export function createFakeClientEventStream({
	stallClose = false,
}: FakeClientEventStreamOptions = {}): FakeClientEventStream {
	const queue: ClientEvent[] = [];
	let wake: (() => void) | null = null;
	let isClosed = false;
	let isEnded = false;

	function notify(): void {
		const w = wake;
		wake = null;
		w?.();
	}

	async function* generate(): AsyncGenerator<ClientEvent> {
		while (!isClosed && !isEnded) {
			const event = queue.shift();
			if (event) {
				yield event;
				continue;
			}
			await new Promise<void>((resolve) => {
				wake = resolve;
			});
		}
	}

	return {
		events: generate(),
		push(event) {
			queue.push(event);
			notify();
		},
		end() {
			isEnded = true;
			notify();
		},
		async close() {
			isClosed = true;
			notify();
			if (stallClose) {
				await new Promise<never>(() => {});
			}
		},
		closed: () => isClosed,
	};
}
