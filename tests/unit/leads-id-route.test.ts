import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/auth/session", () => ({
  requireUser: vi.fn(async () => ({
    id: "lead-admin",
    name: "Lead Admin",
    email: "lead-admin@example.test",
    role: "ADMIN",
    workspaceId: "workspace-a",
    workspaceName: "Workspace A",
  })),
  requireRole: vi.fn(),
}));

vi.mock("@/services/lead.service", () => ({
  getLead: vi.fn(async () => null),
  updateLead: vi.fn(async () => ({ id: "lead-1", title: "Обновлено" })),
  deleteLead: vi.fn(async () => undefined),
}));

vi.mock("@/lib/api/origin", () => ({
  assertSameOrigin: vi.fn(),
}));

import { updateLead } from "@/services/lead.service";
import { PATCH } from "@/app/api/leads/[id]/route";

const params = { params: Promise.resolve({ id: "lead-1" }) };

function patchRequest(body: unknown): NextRequest {
  return new NextRequest("http://localhost:3000/api/leads/lead-1", {
    method: "PATCH",
    headers: { "content-type": "application/json", origin: "http://localhost:3000" },
    body: JSON.stringify(body),
  });
}

async function expectValidationError(body: unknown) {
  const response = await PATCH(patchRequest(body), params);
  const json = (await response.json()) as {
    success: boolean;
    error: { code: string; message: string; details?: unknown };
  };

  expect(response.status).toBe(400);
  expect(json.success).toBe(false);
  expect(json.error.code).toBe("VALIDATION_ERROR");
  expect(json.error.message).toBe("Некорректные данные заявки");
  expect(Array.isArray(json.error.details)).toBe(true);
  expect((json.error.details as unknown[]).length).toBeGreaterThan(0);
  expect(updateLead).not.toHaveBeenCalled();
}

describe("PATCH /api/leads/[id]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    ["whitespace-only title", { title: "   " }],
    ["empty title", { title: "" }],
    ["non-string title", { title: 123 }],
    ["too long title", { title: "x".repeat(256) }],
    ["non-string message", { message: 42 }],
    ["too long message", { message: "x".repeat(20001) }],
    ["too long source", { source: "x".repeat(101) }],
    ["unknown status", { status: "UNKNOWN" }],
    ["unknown priority", { priority: "CRITICAL" }],
    ["unknown category", { category: "seo" }],
    ["unknown intent", { intent: "spam" }],
    ["unknown customer type", { customerType: "b2x" }],
    ["non-string contactId", { contactId: 42 }],
    ["non-string assignedToId", { assignedToId: 42 }],
  ])("returns 400 VALIDATION_ERROR for %s", async (_label, body) => {
    await expectValidationError(body);
  });

  it("accepts an empty object because every field is optional and calls the service", async () => {
    const response = await PATCH(patchRequest({}), params);

    expect(response.status).toBe(200);
    expect(updateLead).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "workspace-a" }),
      "lead-1",
      {},
    );
  });

  it("updates a lead for a valid body and keeps the trim mapping", async () => {
    const response = await PATCH(
      patchRequest({
        title: "  Обновлено  ",
        message: "Новый текст",
        source: "website",
        status: "QUALIFIED",
        priority: "URGENT",
        category: "ai_bot",
        intent: "question",
        customerType: "b2c",
        contactId: null,
        assignedToId: "user-1",
      }),
      params,
    );

    expect(response.status).toBe(200);
    expect(updateLead).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "workspace-a" }),
      "lead-1",
      {
        title: "Обновлено",
        message: "Новый текст",
        source: "website",
        status: "QUALIFIED",
        priority: "URGENT",
        category: "ai_bot",
        intent: "question",
        customerType: "b2c",
        contactId: null,
        assignedToId: "user-1",
      },
    );
  });

  it("keeps nullable enum fields nullable", async () => {
    const response = await PATCH(
      patchRequest({ source: null, category: null, intent: null, customerType: null }),
      params,
    );

    expect(response.status).toBe(200);
    expect(updateLead).toHaveBeenCalledWith(expect.anything(), "lead-1", {
      source: null,
      category: null,
      intent: null,
      customerType: null,
    });
  });
});
