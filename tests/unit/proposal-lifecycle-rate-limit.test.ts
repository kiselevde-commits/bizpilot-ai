import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { rateLimit, resetRateLimitStore } from "@/lib/security/rate-limit";

const WORKSPACE_USER_ID = "proposal-lifecycle-admin";

vi.mock("@/lib/auth/session", () => ({
  requireUser: vi.fn(async () => ({
    id: "proposal-lifecycle-admin",
    name: "Proposal Lifecycle Admin",
    email: "proposal-lifecycle-admin@example.test",
    role: "ADMIN",
    workspaceId: "workspace-a",
    workspaceName: "Workspace A",
  })),
  requireRole: vi.fn(),
}));

vi.mock("@/services/proposal.service", async () => {
  const { z } = await import("zod");

  return {
    issueProposalRevision: vi.fn(async () => ({ id: "revision-1", status: "ISSUED" })),
    createNewProposalRevision: vi.fn(async () => ({ id: "revision-2", status: "DRAFT" })),
    acceptProposalRevision: vi.fn(async () => ({ id: "acceptance-1" })),
    declineProposalRevision: vi.fn(async () => ({ id: "revision-1", status: "DECLINED" })),
    expireProposalRevision: vi.fn(async () => ({ id: "revision-1", status: "EXPIRED" })),
    proposalAcceptSchema: z.any(),
    proposalDeclineSchema: z.any(),
    proposalExpireSchema: z.any(),
  };
});

import {
  acceptProposalRevision,
  createNewProposalRevision,
  declineProposalRevision,
  expireProposalRevision,
  issueProposalRevision,
} from "@/services/proposal.service";
import { POST as issueRoute } from "@/app/api/proposals/[id]/issue/route";
import { POST as revisionsRoute } from "@/app/api/proposals/[id]/revisions/route";
import { POST as acceptRoute } from "@/app/api/proposals/[id]/accept/route";
import { POST as declineRoute } from "@/app/api/proposals/[id]/decline/route";
import { POST as expireRoute } from "@/app/api/proposals/[id]/expire/route";

const PARAMS = { params: Promise.resolve({ id: "proposal-1" }) };
const PROPOSAL_KEY = `proposals:user:${WORKSPACE_USER_ID}`;
const RATE_LIMIT = 100;
const RATE_WINDOW_MS = 60_000;
const JSON_HEADERS = {
  origin: "http://localhost:3000",
  "content-type": "application/json",
  "x-forwarded-for": "203.0.113.10",
};

type LifecycleRoute = {
  name: string;
  path: string;
  handler: (request: NextRequest, context: typeof PARAMS) => Promise<Response>;
  service: ReturnType<typeof vi.fn>;
  expectedStatus: number;
  body?: string;
};

const ROUTES: LifecycleRoute[] = [
  {
    name: "issue",
    path: "/api/proposals/proposal-1/issue",
    handler: issueRoute,
    service: vi.mocked(issueProposalRevision),
    expectedStatus: 200,
  },
  {
    name: "revisions",
    path: "/api/proposals/proposal-1/revisions",
    handler: revisionsRoute,
    service: vi.mocked(createNewProposalRevision),
    expectedStatus: 201,
  },
  {
    name: "accept",
    path: "/api/proposals/proposal-1/accept",
    handler: acceptRoute,
    service: vi.mocked(acceptProposalRevision),
    expectedStatus: 201,
    body: "{}",
  },
  {
    name: "decline",
    path: "/api/proposals/proposal-1/decline",
    handler: declineRoute,
    service: vi.mocked(declineProposalRevision),
    expectedStatus: 200,
    body: "{}",
  },
  {
    name: "expire",
    path: "/api/proposals/proposal-1/expire",
    handler: expireRoute,
    service: vi.mocked(expireProposalRevision),
    expectedStatus: 200,
    body: "{}",
  },
];

function request(path: string, body?: string) {
  return new NextRequest(`http://localhost:3000${path}`, {
    method: "POST",
    headers: JSON_HEADERS,
    ...(body ? { body } : {}),
  });
}

function exhaustProposalBucket() {
  for (let i = 0; i < RATE_LIMIT; i += 1) {
    expect(rateLimit(PROPOSAL_KEY, RATE_LIMIT, RATE_WINDOW_MS).allowed).toBe(true);
  }
}

async function expectRateLimited(response: Response) {
  const json = (await response.json()) as {
    success: boolean;
    data: unknown;
    error: { code: string; message: string; details?: { retryAfterSeconds?: number } };
  };

  const retryAfter = response.headers.get("Retry-After");

  expect(response.status).toBe(429);
  expect(json.success).toBe(false);
  expect(json.data).toBeNull();
  expect(json.error.code).toBe("RATE_LIMITED");
  expect(json.error.details?.retryAfterSeconds).toBeGreaterThan(0);
  expect(retryAfter).not.toBeNull();
  expect(Number(retryAfter)).toBeGreaterThan(0);
  expect(retryAfter).toBe(String(json.error.details?.retryAfterSeconds));
}

describe("Proposal lifecycle API rate limits", () => {
  beforeEach(() => {
    resetRateLimitStore();
    vi.clearAllMocks();
  });

  it.each(ROUTES.map((route) => [route.name, route] as const))(
    "allows ordinary %s requests",
    async (_name, route) => {
      const response = await route.handler(request(route.path, route.body), PARAMS);

      expect(response.status).toBe(route.expectedStatus);
      expect(response.headers.get("Retry-After")).toBeNull();
      expect(route.service).toHaveBeenCalledTimes(1);
    },
  );

  it.each(ROUTES.map((route) => [route.name, route] as const))(
    "allows 100 %s requests and rejects the 101st without calling the service",
    async (_name, route) => {
      let response: Response | null = null;

      for (let i = 0; i < RATE_LIMIT; i += 1) {
        response = await route.handler(request(route.path, route.body), PARAMS);
        expect(response.status).toBe(route.expectedStatus);
      }

      expect(route.service).toHaveBeenCalledTimes(RATE_LIMIT);
      vi.mocked(route.service).mockClear();

      await expectRateLimited(
        await route.handler(request(route.path, route.body), PARAMS),
      );
      expect(route.service).not.toHaveBeenCalled();
    },
  );

  it.each(ROUTES.map((route) => [route.name, route] as const))(
    "returns 429 and Retry-After for %s after the bucket is exhausted",
    async (_name, route) => {
      exhaustProposalBucket();

      await expectRateLimited(
        await route.handler(request(route.path, route.body), PARAMS),
      );
      expect(route.service).not.toHaveBeenCalled();
    },
  );

  it("shares one bucket across lifecycle routes of the same user", async () => {
    const issue = ROUTES[0]!;
    const accept = ROUTES[2]!;

    for (let i = 0; i < 50; i += 1) {
      const issueResponse = await issue.handler(request(issue.path), PARAMS);
      const acceptResponse = await accept.handler(request(accept.path, accept.body), PARAMS);

      expect(issueResponse.status).toBe(issue.expectedStatus);
      expect(acceptResponse.status).toBe(accept.expectedStatus);
    }

    expect(issue.service).toHaveBeenCalledTimes(50);
    expect(accept.service).toHaveBeenCalledTimes(50);

    vi.clearAllMocks();

    const revisions = ROUTES[1]!;
    await expectRateLimited(
      await revisions.handler(request(revisions.path), PARAMS),
    );

    for (const route of ROUTES) {
      expect(route.service).not.toHaveBeenCalled();
    }
  });

  it("returns 401 for an unauthenticated request and does not consume the bucket", async () => {
    const { requireUser } = await import("@/lib/auth/session");
    const { AppError } = await import("@/lib/errors");

    vi.mocked(requireUser).mockRejectedValueOnce(
      new AppError("UNAUTHORIZED", "Authentication required"),
    );

    const issue = ROUTES[0]!;
    const response = await issue.handler(request(issue.path), PARAMS);
    const json = (await response.json()) as {
      success: boolean;
      error: { code: string };
    };

    expect(response.status).toBe(401);
    expect(response.headers.get("Retry-After")).toBeNull();
    expect(json.success).toBe(false);
    expect(json.error.code).toBe("UNAUTHORIZED");
    expect(issue.service).not.toHaveBeenCalled();

    // The rejected request must not have touched the proposals bucket.
    for (let i = 0; i < RATE_LIMIT; i += 1) {
      expect(rateLimit(PROPOSAL_KEY, RATE_LIMIT, RATE_WINDOW_MS).allowed).toBe(true);
    }
  });
});
