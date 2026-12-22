import { AnalysisCreateRequest } from "@virtool/contracts";
import { getAnalysis } from "@virtool/data/analyses/data";
import {
	ForbiddenError,
	requireAuthenticatedRequest,
} from "../auth/middleware";
import { db } from "../composition";
import { getAnalysisErrorResponse } from "./errors";
import { createAnalysisForUser, hasAnalysisRights } from "./service";

function jsonResponse(body: unknown, status: number): Response {
	return Response.json(body, { status });
}

function analysisErrorResponse(err: unknown): Response {
	if (err instanceof ForbiddenError) {
		return new Response("Forbidden", { status: 403 });
	}
	const response = getAnalysisErrorResponse(err);
	if (response) {
		return jsonResponse({ message: response.message }, response.status);
	}
	throw err;
}

function parseRowId(value: string): number | null {
	const id = Number(value);
	return Number.isInteger(id) && id > 0 ? id : null;
}

/** Start an analysis of a sample for `POST /api/v1/samples/{id}/analyses`. */
export async function handleAnalysisCreate(
	request: Request,
	sampleId: string,
): Promise<Response> {
	const principal = await requireAuthenticatedRequest(request);
	if (principal instanceof Response) {
		return principal;
	}
	const id = parseRowId(sampleId);
	if (id === null) {
		return jsonResponse({ message: "Invalid sample id." }, 400);
	}

	let input: unknown;
	try {
		input = await request.json();
	} catch {
		return jsonResponse({ message: "A JSON body is required." }, 400);
	}

	const parsed = AnalysisCreateRequest.safeParse(input);
	if (!parsed.success) {
		return jsonResponse({ message: "Invalid analysis." }, 422);
	}

	try {
		return jsonResponse(
			await createAnalysisForUser(id, parsed.data, principal.userId),
			201,
		);
	} catch (err) {
		return analysisErrorResponse(err);
	}
}

/** Read an analysis for `GET /api/v1/analyses/{id}`. */
export async function handleAnalysisGet(
	request: Request,
	analysisId: string,
): Promise<Response> {
	const principal = await requireAuthenticatedRequest(request);
	if (principal instanceof Response) {
		return principal;
	}
	const id = parseRowId(analysisId);
	if (id === null) {
		return jsonResponse({ message: "Invalid analysis id." }, 400);
	}
	if (!(await hasAnalysisRights(id, principal.userId, ["read"]))) {
		return new Response("Forbidden", { status: 403 });
	}
	try {
		return jsonResponse(await getAnalysis(db, id), 200);
	} catch (err) {
		return analysisErrorResponse(err);
	}
}
