import { SampleCreateRequest } from "@virtool/contracts";
import { getSample } from "@virtool/data/samples/data";
import { requireAuthenticatedRequest } from "../auth/middleware";
import { hasPermission } from "../auth/policy";
import { db } from "../composition";
import { getSampleErrorResponse } from "./errors";
import { createSampleForUser, hasSampleRight } from "./service";

function jsonResponse(body: unknown, status: number): Response {
	return Response.json(body, { status });
}

function sampleErrorResponse(err: unknown): Response {
	const response = getSampleErrorResponse(err);
	if (response) {
		return jsonResponse({ message: response.message }, response.status);
	}
	throw err;
}

/** Create a sample from uploaded reads for `POST /api/v1/samples`. */
export async function handleSampleCreate(request: Request): Promise<Response> {
	const principal = await requireAuthenticatedRequest(request);
	if (principal instanceof Response) {
		return principal;
	}
	if (!(await hasPermission(principal, "create_sample"))) {
		return new Response("Forbidden", { status: 403 });
	}

	let input: unknown;
	try {
		input = await request.json();
	} catch {
		return jsonResponse({ message: "A JSON body is required." }, 400);
	}

	const parsed = SampleCreateRequest.safeParse(input);
	if (!parsed.success) {
		return jsonResponse({ message: "Invalid sample." }, 422);
	}

	try {
		return jsonResponse(
			await createSampleForUser(parsed.data, principal.userId),
			201,
		);
	} catch (err) {
		return sampleErrorResponse(err);
	}
}

/** Read a sample for `GET /api/v1/samples/{id}`. */
export async function handleSampleGet(
	request: Request,
	sampleId: string,
): Promise<Response> {
	const principal = await requireAuthenticatedRequest(request);
	if (principal instanceof Response) {
		return principal;
	}
	const id = Number(sampleId);
	if (!Number.isInteger(id) || id <= 0) {
		return jsonResponse({ message: "Invalid sample id." }, 400);
	}
	if (!(await hasSampleRight(id, principal.userId, "read"))) {
		return new Response("Forbidden", { status: 403 });
	}
	try {
		return jsonResponse(await getSample(db, id), 200);
	} catch (err) {
		return sampleErrorResponse(err);
	}
}
