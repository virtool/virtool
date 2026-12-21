import { requireAuthenticatedRequest } from "@server/auth/middleware";
import { listenForClientEvents } from "@server/events/listen";
import { watchForRevocation } from "@server/events/revocation";
import { createEventStreamBody } from "@server/events/stream";
import { createFileRoute } from "@tanstack/react-router";

/**
 * Shorter than the idle timeout of any proxy likely to sit in front of the
 * stream, so an idle stream stays open.
 */
const HEARTBEAT_MS = 15_000;

const REVOCATION_CHECK_MS = 25_000;

/**
 * Answer the client's probe for why its stream was rejected.
 *
 * The `error` event on an `EventSource` carries no status code, so a client
 * whose connection the browser gave up on cannot tell a revoked session (401)
 * from a proxy 502 during a deploy. This runs the same gate as the stream and
 * reports the status without opening one.
 */
async function handleEventsProbe({
	request,
}: {
	request: Request;
}): Promise<Response> {
	const gate = await requireAuthenticatedRequest(request);

	// A HEAD response carries no body, so answer with the status alone.
	return new Response(null, {
		status: gate instanceof Response ? gate.status : 204,
	});
}

async function handleEvents({
	request,
}: {
	request: Request;
}): Promise<Response> {
	const gate = await requireAuthenticatedRequest(request);
	if (gate instanceof Response) {
		return gate;
	}

	const body = createEventStreamBody({
		source: listenForClientEvents(),
		userId: gate.userId,
		signal: request.signal,
		heartbeatMs: HEARTBEAT_MS,
		// Closing the stream is the whole revocation signal. The client
		// reconnects, the handshake answers 401, and it ends the session from
		// there — one path, rather than a second in-stream frame type.
		watch: (close) => watchForRevocation(request, REVOCATION_CHECK_MS, close),
	});

	return new Response(body, {
		headers: {
			"Cache-Control": "no-cache, no-transform",
			Connection: "keep-alive",
			"Content-Type": "text/event-stream",
			"X-Accel-Buffering": "no",
		},
	});
}

export const Route = createFileRoute("/events")({
	server: {
		handlers: {
			GET: handleEvents,
			HEAD: handleEventsProbe,
		},
	},
});
