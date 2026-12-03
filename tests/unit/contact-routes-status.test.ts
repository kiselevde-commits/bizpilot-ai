import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/auth/session", () => ({
  requireUser: vi.fn(async () => ({
    id: "contact-admin",
    name: "Contact Admin",
    email: "contact-admin@example.test",
    role: "ADMIN",
    workspaceId: "workspace-a",
    workspaceName: "Workspace A",
  })),
  requireRole: vi.fn(),
}));

vi.mock("@/services/contact.service", () => ({
  listContacts: vi.fn(async () => ({
    items: [],
    pagination: { page: 1, limit: 20, total: 0, totalPages: 0 },
  })),
  createContact: vi.fn(async () => ({ contact: { id: "contact-1" } })),
  getContact: vi.fn(async () => null),
  updateContact: vi.fn(async () => ({ id: "contact-1" })),
  deleteContact: vi.fn(async () => undefined),
}));

import { createContact, getContact, updateContact } from "@/services/contact.service";
import { POST as createContactRoute } from "@/app/api/contacts/route";
import { GET as getContactRoute, PATCH as updateContactRoute } from "@/app/api/contacts/[id]/route";

const params = { params: Promise.resolve({ id: "contact-1" }) };

function request(path: string, init?: ConstructorParameters<typeof NextRequest>[1]) {
  return new NextRequest(`http://localhost:3000${path}`, {
    headers: { origin: "http://localhost:3000" },
    ...init,
  });
}

async function expectError(response: Response, status: number, code: string) {
  const json = (await response.json()) as {
    success: boolean;
    error: { code: string };
  };

  expect(response.status).toBe(status);
  expect(json.success).toBe(false);
  expect(json.error.code).toBe(code);
}

describe("Contact route client status", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    ["missing name", {}],
    ["empty name", { name: "   " }],
    ["non-string name", { name: 123 }],
    ["invalid status", { name: "Client", status: "UNKNOWN" }],
  ])("returns 400 for %s instead of a masked 500", async (_label, body) => {
    const response = await createContactRoute(
      request("/api/contacts", {
        method: "POST",
        headers: { origin: "http://localhost:3000", "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );

    await expectError(response, 400, "VALIDATION_ERROR");
    expect(createContact).not.toHaveBeenCalled();
  });

  it("returns 400 for an invalid update body", async () => {
    const response = await updateContactRoute(
      request("/api/contacts/contact-1", {
        method: "PATCH",
        headers: { origin: "http://localhost:3000", "content-type": "application/json" },
        body: JSON.stringify({ name: "" }),
      }),
      params,
    );

    await expectError(response, 400, "VALIDATION_ERROR");
    expect(updateContact).not.toHaveBeenCalled();
  });

  it.each(["missing", "cross-workspace", "not-a-uuid", "x".repeat(200)])(
    "returns 404 for a %s Contact id without leaking existence",
    async (id) => {
      vi.mocked(getContact).mockResolvedValueOnce(null);

      const response = await getContactRoute(request(`/api/contacts/${encodeURIComponent(id)}`), {
        params: Promise.resolve({ id }),
      });

      await expectError(response, 404, "NOT_FOUND");
      expect(getContact).toHaveBeenCalledWith(
        expect.objectContaining({ workspaceId: "workspace-a" }),
        id,
      );
    },
  );

  it("does not mask an unexpected read failure as 404", async () => {
    vi.mocked(getContact).mockRejectedValueOnce(new Error("database offline"));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);

    try {
      const response = await getContactRoute(request("/api/contacts/contact-1"), params);

      await expectError(response, 500, "INTERNAL_ERROR");
    } finally {
      consoleError.mockRestore();
    }
  });
});
