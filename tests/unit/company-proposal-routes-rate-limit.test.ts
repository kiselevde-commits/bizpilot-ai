import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { rateLimit, resetRateLimitStore } from "@/lib/security/rate-limit";

vi.mock("@/lib/auth/session", () => ({
  requireUser: vi.fn(async () => ({
    id: "commercial-admin",
    name: "Commercial Admin",
    email: "commercial-admin@example.test",
    role: "ADMIN",
    workspaceId: "workspace-a",
    workspaceName: "Workspace A",
  })),
  requireRole: vi.fn(),
}));

vi.mock("@/services/company.service", async () => {
  const { z } = await import("zod");

  return {
    listCompanies: vi.fn(),
    createCompany: vi.fn(async () => ({ id: "company-1" })),
    getCompany: vi.fn(),
    updateCompany: vi.fn(async () => ({ id: "company-1" })),
    deleteCompany: vi.fn(),
    companyCreateSchema: z.any(),
    companyUpdateSchema: z.any(),
  };
});

vi.mock("@/services/proposal.service", async () => {
  const { z } = await import("zod");

  return {
    listProposals: vi.fn(),
    createProposal: vi.fn(async () => ({ id: "proposal-1" })),
    getProposal: vi.fn(),
    updateDraftRevision: vi.fn(async () => ({ id: "revision-1" })),
    proposalCreateSchema: z.any(),
    proposalUpdateSchema: z.any(),
  };
});

import { POST as createCompanyRoute } from "@/app/api/companies/route";
import { PATCH as updateCompanyRoute } from "@/app/api/companies/[id]/route";
import { POST as createProposalRoute } from "@/app/api/proposals/route";
import { PATCH as updateProposalRoute } from "@/app/api/proposals/[id]/route";

const WORKSPACE_USER_ID = "commercial-admin";
const COMPANY_KEY = `companies:user:${WORKSPACE_USER_ID}`;
const PROPOSAL_KEY = `proposals:user:${WORKSPACE_USER_ID}`;

function companyRequest(path: string, method: "POST" | "PATCH", body: unknown) {
  return new NextRequest(`http://localhost:3000${path}`, {
    method,
    headers: { origin: "http://localhost:3000", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function proposalRequest(path: string, method: "POST" | "PATCH", body: unknown) {
  return new NextRequest(`http://localhost:3000${path}`, {
    method,
    headers: { origin: "http://localhost:3000", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function exhaust(key: string) {
  for (let i = 0; i < 100; i += 1) {
    expect(rateLimit(key, 100, 60_000).allowed).toBe(true);
  }
}

async function expectRateLimited(response: Response) {
  const json = (await response.json()) as {
    success: boolean;
    error: { code: string; details?: { retryAfterSeconds?: number } };
  };

  expect(response.status).toBe(429);
  expect(json.success).toBe(false);
  expect(json.error.code).toBe("RATE_LIMITED");
  expect(json.error.details?.retryAfterSeconds).toBeGreaterThan(0);
  expect(response.headers.get("Retry-After")).toBe(String(json.error.details?.retryAfterSeconds));
}

const proposalBody = {
  title: "Proposal",
  companyId: "company-1",
  items: [{ name: "Item", quantity: "1", unitPrice: "100" }],
};

const proposalUpdateBody = {
  ...proposalBody,
  expectedUpdatedAt: "2026-11-24T09:00:00.000Z",
};

describe("Company/Proposal API rate limits", () => {
  beforeEach(() => {
    resetRateLimitStore();
    vi.clearAllMocks();
  });

  it("allows ordinary company create/update requests", async () => {
    const created = await createCompanyRoute(
      companyRequest("/api/companies", "POST", { name: "Acme" }),
    );
    const updated = await updateCompanyRoute(
      companyRequest("/api/companies/company-1", "PATCH", { name: "Acme New" }),
      { params: Promise.resolve({ id: "company-1" }) },
    );

    expect(created.status).toBe(201);
    expect(updated.status).toBe(200);
  });

  it("allows ordinary proposal create/update requests", async () => {
    const created = await createProposalRoute(
      proposalRequest("/api/proposals", "POST", proposalBody),
    );
    const updated = await updateProposalRoute(
      proposalRequest("/api/proposals/proposal-1", "PATCH", proposalUpdateBody),
      { params: Promise.resolve({ id: "proposal-1" }) },
    );

    expect(created.status).toBe(201);
    expect(updated.status).toBe(200);
  });

  it("returns 429 and Retry-After for company POST after the bucket is exhausted", async () => {
    exhaust(COMPANY_KEY);

    await expectRateLimited(
      await createCompanyRoute(companyRequest("/api/companies", "POST", { name: "Acme" })),
    );
  });

  it("returns 429 and Retry-After for company PATCH after the bucket is exhausted", async () => {
    exhaust(COMPANY_KEY);

    await expectRateLimited(
      await updateCompanyRoute(
        companyRequest("/api/companies/company-1", "PATCH", { name: "Acme New" }),
        { params: Promise.resolve({ id: "company-1" }) },
      ),
    );
  });

  it("returns 429 and Retry-After for proposal POST after the bucket is exhausted", async () => {
    exhaust(PROPOSAL_KEY);

    await expectRateLimited(
      await createProposalRoute(proposalRequest("/api/proposals", "POST", proposalBody)),
    );
  });

  it("returns 429 and Retry-After for proposal PATCH after the bucket is exhausted", async () => {
    exhaust(PROPOSAL_KEY);

    await expectRateLimited(
      await updateProposalRoute(
        proposalRequest("/api/proposals/proposal-1", "PATCH", proposalUpdateBody),
        { params: Promise.resolve({ id: "proposal-1" }) },
      ),
    );
  });
});
