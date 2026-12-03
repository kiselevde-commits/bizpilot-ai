import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "@/lib/auth/session";
import {
  createProposal,
  listProposals,
  proposalCreateSchema,
  type ProposalListQuery,
} from "@/services/proposal.service";
import { jsonSuccess, jsonError } from "@/lib/api/envelope";
import { handleApiError } from "@/lib/api/handle-error";
import { assertJsonContentType, readJsonBody } from "@/lib/api/body-limit";
import { paginationQuerySchema } from "@/lib/validation/query";
import { assertSameOrigin } from "@/lib/api/origin";
import { buildRateLimitKey, enforceRateLimit } from "@/lib/api/server-handler";
import { getClientIp } from "@/lib/api/request-ip";

const PROPOSAL_BODY_LIMIT = 1024 * 1024;
const PROPOSAL_RATE_LIMIT = 100;
const PROPOSAL_RATE_WINDOW_MS = 60_000;

export async function GET(request: NextRequest): Promise<Response> {
  try {
    const user = await requireUser();

    const searchParams = request.nextUrl.searchParams;
    const query: ProposalListQuery = {
      page: Number(searchParams.get("page") ?? "1"),
      limit: Number(searchParams.get("limit") ?? "20"),
      search: searchParams.get("search") ?? "",
      sort: searchParams.get("sort") ?? "createdAt:desc",
      status: searchParams.get("status") ?? undefined,
      companyId: searchParams.get("companyId") ?? undefined,
      contactId: searchParams.get("contactId") ?? undefined,
    };

    const parsed = paginationQuerySchema.safeParse({
      page: query.page,
      limit: query.limit,
      search: query.search,
      sort: query.sort,
    });

    if (!parsed.success) {
      return jsonError("VALIDATION_ERROR", "Некорректные параметры запроса", 400);
    }

    const result = await listProposals(user, { ...query, ...parsed.data });

    return jsonSuccess(result);
  } catch (error) {
    const handled = handleApiError(error);

    return NextResponse.json(handled.body, { status: handled.status });
  }
}

export async function POST(request: NextRequest): Promise<Response> {
  try {
    const user = await requireUser();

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

    const parsed = proposalCreateSchema.safeParse(rawBody);

    if (!parsed.success) {
      return jsonError(
        "VALIDATION_ERROR",
        "Некорректные данные предложения",
        400,
        parsed.error.issues,
      );
    }

    const proposal = await createProposal(user, parsed.data);

    return jsonSuccess(proposal, { status: 201 });
  } catch (error) {
    const handled = handleApiError(error);

    return NextResponse.json(handled.body, { status: handled.status });
  }
}
