import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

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
  getTask: vi.fn(async () => null),
  updateTask: vi.fn(async () => ({ id: "task-1", title: "Обновлено" })),
  deleteTask: vi.fn(async () => undefined),
}));

vi.mock("@/lib/api/origin", () => ({
  assertSameOrigin: vi.fn(),
}));

import { updateTask } from "@/services/task.service";
import { PATCH } from "@/app/api/tasks/[id]/route";

const params = { params: Promise.resolve({ id: "task-1" }) };

function patchRequest(body: unknown): NextRequest {
  return new NextRequest("http://localhost:3000/api/tasks/task-1", {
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
  expect(json.error.message).toBe("Некорректные данные задачи");
  expect(Array.isArray(json.error.details)).toBe(true);
  expect((json.error.details as unknown[]).length).toBeGreaterThan(0);
  expect(updateTask).not.toHaveBeenCalled();
}

describe("PATCH /api/tasks/[id]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    ["whitespace-only title", { title: "   " }],
    ["empty title", { title: "" }],
    ["non-string title", { title: 123 }],
    ["too long title", { title: "x".repeat(256) }],
    ["too long description", { description: "x".repeat(2001) }],
    ["unknown status", { status: "UNKNOWN" }],
    ["null status", { status: null }],
    ["unknown priority", { priority: "CRITICAL" }],
    ["null priority", { priority: null }],
    ["invalid due date", { dueDate: "not-a-date" }],
    ["non-string assignedToId", { assignedToId: 42 }],
    ["non-string leadId", { leadId: 42 }],
    ["non-string contactId", { contactId: 42 }],
  ])("returns 400 VALIDATION_ERROR for %s", async (_label, body) => {
    await expectValidationError(body);
  });

  it("accepts an empty object because every field is optional and calls the service", async () => {
    const response = await PATCH(patchRequest({}), params);

    expect(response.status).toBe(200);
    expect(updateTask).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "workspace-a" }),
      "task-1",
      {},
    );
  });

  it("updates a task for a valid body and keeps the trim mapping", async () => {
    const response = await PATCH(
      patchRequest({
        title: "  Обновлено  ",
        description: "Новое описание",
        status: "DONE",
        priority: "LOW",
        dueDate: "2026-12-02T10:00:00.000Z",
        assignedToId: "user-2",
        leadId: null,
        contactId: "contact-2",
      }),
      params,
    );

    expect(response.status).toBe(200);
    expect(updateTask).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "workspace-a" }),
      "task-1",
      {
        title: "Обновлено",
        description: "Новое описание",
        status: "DONE",
        priority: "LOW",
        dueDate: "2026-12-02T10:00:00.000Z",
        assignedToId: "user-2",
        leadId: null,
        contactId: "contact-2",
      },
    );
  });

  it("keeps an empty dueDate string valid, as before", async () => {
    const response = await PATCH(patchRequest({ dueDate: "" }), params);

    expect(response.status).toBe(200);
    expect(updateTask).toHaveBeenCalledWith(expect.anything(), "task-1", { dueDate: "" });
  });
});
