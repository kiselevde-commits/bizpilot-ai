import { beforeEach, describe, expect, it, vi } from "vitest";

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
  listLeads: vi.fn(async () => ({
    items: [],
    pagination: { page: 1, limit: 20, total: 0, totalPages: 0 },
  })),
  createLead: vi.fn(async () => ({ id: "lead-1" })),
}));

vi.mock("@/lib/api/origin", () => ({
  assertSameOrigin: vi.fn(),
}));

import { createLead } from "@/services/lead.service";
import { POST } from "@/app/api/leads/route";

const URL = "http://localhost:3000/api/leads";

function postRequest(body: unknown): Request {
  return new Request(URL, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost:3000" },
    body: JSON.stringify(body),
  });
}

async function expectValidationError(body: unknown) {
  const response = await POST(postRequest(body) as never);
  const json = (await response.json()) as {
    success: boolean;
    error: { code: string; message: string; details?: unknown };
  };

  expect(response.status).toBe(400);
  expect(json.success).toBe(false);
  expect(json.error.code).toBe("VALIDATION_ERROR");
  expect(json.error.message).toBe("Некорректные данные заявки");
  expect(json.error.details).toBeDefined();
  expect(createLead).not.toHaveBeenCalled();
}

const validBody = {
  title: "Новая заявка",
  message: "Нужна автоматизация отдела продаж",
};

describe("POST /api/leads", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 400 VALIDATION_ERROR when title is missing instead of a masked 500", async () => {
    await expectValidationError({ message: "Нужна автоматизация отдела продаж" });
  });

  it.each([
    ["empty title", { ...validBody, title: "   " }],
    ["non-string title", { ...validBody, title: 123 }],
    ["too long title", { ...validBody, title: "x".repeat(256) }],
    ["missing message", { title: "Новая заявка" }],
    ["empty message", { ...validBody, message: "" }],
    ["too long message", { ...validBody, message: "x".repeat(20001) }],
    ["too long source", { ...validBody, source: "x".repeat(101) }],
    ["unknown status", { ...validBody, status: "UNKNOWN" }],
    ["unknown priority", { ...validBody, priority: "CRITICAL" }],
    ["unknown category", { ...validBody, category: "seo" }],
    ["unknown intent", { ...validBody, intent: "spam" }],
    ["unknown customer type", { ...validBody, customerType: "b2x" }],
    ["non-string contactId", { ...validBody, contactId: 42 }],
    ["non-string assignedToId", { ...validBody, assignedToId: 42 }],
  ])("returns 400 VALIDATION_ERROR for %s", async (_label, body) => {
    await expectValidationError(body);
  });

  it("creates a lead for a valid body and keeps the 201 contract", async () => {
    const response = await POST(
      postRequest({
        ...validBody,
        source: "website",
        status: "NEW",
        priority: "HIGH",
        category: "business_automation",
        intent: "request",
        customerType: "b2b",
        contactId: "contact-1",
        assignedToId: "user-1",
      }) as never,
    );
    const json = (await response.json()) as {
      success: boolean;
      data: { id: string };
    };

    expect(response.status).toBe(201);
    expect(json.success).toBe(true);
    expect(json.data.id).toBe("lead-1");
    expect(createLead).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "workspace-a" }),
      {
        title: "Новая заявка",
        message: "Нужна автоматизация отдела продаж",
        source: "website",
        status: "NEW",
        priority: "HIGH",
        category: "business_automation",
        intent: "request",
        customerType: "b2b",
        contactId: "contact-1",
        assignedToId: "user-1",
      },
    );
  });

  it("keeps optional fields nullable and unspecified", async () => {
    const response = await POST(postRequest(validBody) as never);

    expect(response.status).toBe(201);
    expect(createLead).toHaveBeenCalledWith(expect.anything(), {
      title: "Новая заявка",
      message: "Нужна автоматизация отдела продаж",
      source: null,
      status: undefined,
      priority: undefined,
      category: null,
      intent: null,
      customerType: null,
      contactId: null,
      assignedToId: null,
    });
  });
});
