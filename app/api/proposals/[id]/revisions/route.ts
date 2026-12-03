import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "@/lib/auth/session";
import { createNewProposalRevision } from "@/services/proposal.service";
import { jsonSuccess } from "@/lib/api/envelope";
import { handleApiError } from "@/lib/api/handle-error";
import { assertSameOrigin } from "@/lib/api/origin";
import { assertNoRequestBody } from "@/lib/api/body-limit";
import { buildRateLimitKey, enforceRateLimit } from "@/lib/api/server-handler";
import { getClientIp } from "@/lib/api/request-ip";

const PROPOSAL_RATE_LIMIT = 100;
const PROPOSAL_RATE_WINDOW_MS = 60_000;

export async function POST(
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
    await assertNoRequestBody(request);

    const revision = await createNewProposalRevision(user, id);

    return jsonSuccess(revision, { status: 201 });
  } catch (error) {
    const handled = handleApiError(error);

    return NextResponse.json(handled.body, { status: handled.status });
  }
}
