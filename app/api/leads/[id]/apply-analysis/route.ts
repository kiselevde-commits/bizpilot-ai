import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "@/lib/auth/session";
import { AIService } from "@/services/ai.service";
import { assertJsonContentType, readJsonBody } from "@/lib/api/body-limit";
import { handleApiError } from "@/lib/api/handle-error";
import { assertSameOrigin } from "@/lib/api/origin";
import { enforceRateLimit } from "@/lib/api/server-handler";
import { CUSTOMER_TYPES, LEAD_CATEGORIES, LEAD_INTENTS } from "@/lib/constants";
import { z } from "zod";

const AI_BODY_LIMIT = 256 * 1024;
const MAX_SCORE_BREAKDOWN_KEYS = 10;

const ScoreBreakdownSchema = z
  .record(z.string().min(1).max(100), z.number().int().min(0).max(100))
  .refine((value) => Object.keys(value).length <= MAX_SCORE_BREAKDOWN_KEYS, {
    message: "Слишком много факторов в разбивке оценки",
  });

const ApplyAnalysisBodySchema = z.object({
  summary: z.string().max(300).nullable().optional(),
  leadScore: z.number().int().min(0).max(100).nullable().optional(),
  category: z.enum(LEAD_CATEGORIES).nullable().optional(),
  intent: z.enum(LEAD_INTENTS).nullable().optional(),
  customerType: z.enum(CUSTOMER_TYPES).nullable().optional(),
  priority: z
    .enum(["LOW", "MEDIUM", "HIGH", "URGENT"])
    .nullable()
    .optional(),
  scoreBreakdown: ScoreBreakdownSchema.nullable().optional(),
});

export const dynamic = "force-dynamic";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const user = await requireUser();
    const { id } = await params;

    assertSameOrigin(request, process.env.APP_BASE_URL ?? request.nextUrl.origin);

    // Dedicated bucket: applying a saved analysis must not consume the
    // expensive `ai:user` analysis quota.
    const limited = enforceRateLimit(`ai:apply:user:${user.id}`, 30, 60_000);

    if (limited) return limited;

    assertJsonContentType(request);
    const rawBody = await readJsonBody(request, AI_BODY_LIMIT);

    const parsed = ApplyAnalysisBodySchema.safeParse(rawBody);

    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          data: null,
          error: { code: "VALIDATION_ERROR", message: "Некорректный запрос" },
        },
        { status: 400 },
      );
    }

    const aiService = new AIService();

    // Pass the parsed body as-is: absent keys stay undefined so a partial
    // update keeps the stored values instead of clearing them with null.
    const result = await aiService.applyAnalysis(id, parsed.data, user);

    return NextResponse.json({
      success: true,
      data: result,
      error: null,
    });
  } catch (error) {
    const handled = handleApiError(error);

    return NextResponse.json(handled.body, { status: handled.status });
  }
}
