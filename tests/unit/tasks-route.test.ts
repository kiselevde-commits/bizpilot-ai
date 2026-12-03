import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/session", () => ({
  requireUser: vi.fn(async () => ({
    id: "task-admin",
    name: "Task Admin",
    email: "task-admin@example.test",
    role: "ADMIN",
    workspaceId: "workspace-a",
    workspaceName: "Workspace A",
  })),
  requireRole: vi.fn(),
}));

vi.mock("@/services/task.service", () => ({
  listTasks: vi.fn(async () => ({
    items: [],
    pagination: { page: 1, limit: 20, total: 0, totalPages: 0 },
  })),
  createTask: vi.fn(async () => ({ id: "task-1" })),
}));

vi.mock("@/lib/api/origin", () => ({
  assertSameOrigin: vi.fn(),
}));

import { createTask } from "@/services/task.service";
import { POST } from "@/app/api/tasks/route";

const URL = "http://localhost:3000/api/tasks";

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
  expect(json.error.message).toBe("Некорректные данные задачи");
  expect(Array.isArray(json.error.details)).toBe(true);
  expect((json.error.details as unknown[]).length).toBeGreaterThan(0);
  expect(createTask).not.toHaveBeenCalled();
}

const validBody = {
  title: "Перезвонить клиенту",
  status: "TODO",
  priority: "HIGH",
};

describe("POST /api/tasks", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 400 VALIDATION_ERROR when title is missing instead of a masked 500", async () => {
    await expectValidationError({ status: "TODO", priority: "HIGH" });
  });

  it.each([
    ["whitespace-only title", { ...validBody, title: "   " }],
    ["empty title", { ...validBody, title: "" }],
    ["non-string title", { ...validBody, title: 123 }],
    ["too long title", { ...validBody, title: "x".repeat(256) }],
    ["too long description", { ...validBody, description: "x".repeat(2001) }],
    ["unknown status", { ...validBody, status: "UNKNOWN" }],
    ["null status", { ...validBody, status: null }],
    ["unknown priority", { ...validBody, priority: "CRITICAL" }],
    ["null priority", { ...validBody, priority: null }],
    ["invalid due date", { ...validBody, dueDate: "not-a-date" }],
    ["non-string assignedToId", { ...validBody, assignedToId: 42 }],
    ["non-string leadId", { ...validBody, leadId: 42 }],
    ["non-string contactId", { ...validBody, contactId: 42 }],
  ])("returns 400 VALIDATION_ERROR for %s", async (_label, body) => {
    await expectValidationError(body);
  });

  it("creates a task for a valid body and keeps the 201 contract", async () => {
    const response = await POST(
      postRequest({
        ...validBody,
        title: "  Перезвонить клиенту  ",
        description: "Обсудить договор",
        dueDate: "2026-12-01T10:00:00.000Z",
        assignedToId: "user-1",
        leadId: "lead-1",
        contactId: "contact-1",
      }) as never,
    );
    const json = (await response.json()) as {
      success: boolean;
      data: { id: string };
    };

    expect(response.status).toBe(201);
    expect(json.success).toBe(true);
    expect(json.data.id).toBe("task-1");
    expect(createTask).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "workspace-a" }),
      {
        title: "Перезвонить клиенту",
        description: "Обсудить договор",
        status: "TODO",
        priority: "HIGH",
        dueDate: "2026-12-01T10:00:00.000Z",
        assignedToId: "user-1",
        leadId: "lead-1",
        contactId: "contact-1",
      },
    );
  });

  it("keeps optional fields nullable and unspecified", async () => {
    const response = await POST(postRequest({ title: "Задача" }) as never);

    expect(response.status).toBe(201);
    expect(createTask).toHaveBeenCalledWith(expect.anything(), {
      title: "Задача",
      description: null,
      status: undefined,
      priority: undefined,
      dueDate: null,
      assignedToId: null,
      leadId: null,
      contactId: null,
    });
  });
});
