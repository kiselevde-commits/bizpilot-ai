import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/auth/session", () => ({
  requireUser: vi.fn(async () => ({
    id: "proposal-admin",
    name: "Proposal Admin",
    email: "proposal-admin@example.test",
    role: "ADMIN",
    workspaceId: "workspace-a",
    workspaceName: "Workspace A",
  })),
  requireRole: vi.fn(),
}));

vi.mock("@/services/proposal.service", () => ({
  issueProposalRevision: vi.fn(async () => ({ id: "revision-1", status: "ISSUED" })),
  createNewProposalRevision: vi.fn(async () => ({
    id: "revision-2",
    status: "DRAFT",
  })),
}));

import { issueProposalRevision, createNewProposalRevision } from "@/services/proposal.service";
import { POST as issueRoute } from "@/app/api/proposals/[id]/issue/route";
import { POST as revisionsRoute } from "@/app/api/proposals/[id]/revisions/route";

const params = { params: Promise.resolve({ id: "proposal-1" }) };

function request(init?: ConstructorParameters<typeof NextRequest>[1]) {
  return new NextRequest("http://localhost:3000/api/proposals/proposal-1/issue", {
    method: "POST",
    headers: { origin: "http://localhost:3000" },
    ...init,
  });
}

async function expectValidationError(response: Response) {
  const json = (await response.json()) as {
    success: boolean;
    error: { code: string; message: string };
  };

  expect(response.status).toBe(400);
  expect(json.success).toBe(false);
  expect(json.error.code).toBe("VALIDATION_ERROR");
}

describe("Proposal issue/revisions request guards", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("keeps the body-less issue request used by the UI working", async () => {
    const response = await issueRoute(request(), params);

    expect(response.status).toBe(200);
    expect(issueProposalRevision).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "workspace-a" }),
      "proposal-1",
    );
  });

  it("accepts an explicit JSON Content-Type with an empty body", async () => {
    const response = await issueRoute(
      request({ headers: { origin: "http://localhost:3000", "content-type": "application/json" } }),
      params,
    );

    expect(response.status).toBe(200);
  });

  it("keeps the body-less revisions request working", async () => {
    const response = await revisionsRoute(request(), params);

    expect(response.status).toBe(201);
    expect(createNewProposalRevision).toHaveBeenCalled();
  });

  it.each([
    ["a JSON object", "application/json", "{}"],
    ["invalid JSON", "application/json", "{"],
    ["a whitespace body", "application/json", "   "],
  ])("rejects %s before calling the service", async (_label, contentType, body) => {
    const response = await issueRoute(
      request({
        headers: { origin: "http://localhost:3000", "content-type": contentType },
        body,
      }),
      params,
    );

    await expectValidationError(response);
    expect(issueProposalRevision).not.toHaveBeenCalled();
  });

  it("rejects a body on the revisions endpoint", async () => {
    const response = await revisionsRoute(
      request({
        headers: { origin: "http://localhost:3000", "content-type": "application/json" },
        body: "{}",
      }),
      params,
    );

    await expectValidationError(response);
    expect(createNewProposalRevision).not.toHaveBeenCalled();
  });

  it("rejects a non-JSON media type even without a body", async () => {
    const response = await issueRoute(
      request({ headers: { origin: "http://localhost:3000", "content-type": "text/plain" } }),
      params,
    );

    await expectValidationError(response);
    expect(issueProposalRevision).not.toHaveBeenCalled();
  });

  it("does not mask an unexpected service failure as a client error", async () => {
    vi.mocked(issueProposalRevision).mockRejectedValueOnce(new Error("database offline"));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);

    try {
      const response = await issueRoute(request(), params);
      const json = (await response.json()) as { success: boolean; error: { code: string } };

      expect(response.status).toBe(500);
      expect(json.error.code).toBe("INTERNAL_ERROR");
    } finally {
      consoleError.mockRestore();
    }
  });
});
