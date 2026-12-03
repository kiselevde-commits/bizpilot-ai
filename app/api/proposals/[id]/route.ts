import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "@/lib/auth/session";
import {
  getProposal,
  proposalUpdateSchema,
  updateDraftRevision,
} from "@/services/proposal.service";
import { jsonSuccess, jsonError } from "@/lib/api/envelope";
import { handleApiError } from "@/lib/api/handle-error";
import { assertJsonContentType, readJsonBody } from "@/lib/api/body-limit";
import { assertSameOrigin } from "@/lib/api/origin";
import { buildRateLimitKey, enforceRateLimit } from "@/lib/api/server-handler";
import { getClientIp } from "@/lib/api/request-ip";

const PROPOSAL_BODY_LIMIT = 1024 * 1024;
const PROPOSAL_RATE_LIMIT = 100;
const PROPOSAL_RATE_WINDOW_MS = 60_000;

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const user = await requireUser();
    const { id } = await params;

    const proposal = await getProposal(user, id);

    if (!proposal) {
      return jsonError("NOT_FOUND", "Предложение не найдено", 404);
    }

    return jsonSuccess(proposal);
  } catch (error) {
    const handled = handleApiError(error);

    return NextResponse.json(handled.body, { status: handled.status });
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const user = await requireUser();
    const { id } = await params;

    const limited = enforceRateLimit(
      buildRateLimitKey("proposals", getClientIp(request), user.id),
      PROPOSAL_RATE_LIMIT,
      PROPOSAL_RATE_WINDOW_MS,
    );

    if (limited) {
      return limited;
    }

    assertSameOrigin(request, process.env.APP_BASE_URL ?? request.nextUrl.origin);
    assertJsonContentType(request);
    const rawBody = await readJsonBody(request, PROPOSAL_BODY_LIMIT);

    const parsed = proposalUpdateSchema.safeParse(rawBody);

    if (!parsed.success) {
      return jsonError(
        "VALIDATION_ERROR",
        "Некорректные данные предложения",
        400,
        parsed.error.issues,
      );
    }

    const revision = await updateDraftRevision(user, id, parsed.data);

    return jsonSuccess(revision);
  } catch (error) {
    const handled = handleApiError(error);

    return NextResponse.json(handled.body, { status: handled.status });
  }
}
