import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { rateLimit, resetRateLimitStore } from "@/lib/security/rate-limit";

vi.mock("@/lib/auth/session", () => ({
  requireUser: vi.fn(async () => ({
    id: "order-admin",
    name: "Order Admin",
    email: "order-admin@example.test",
    role: "ADMIN",
    workspaceId: "workspace-a",
    workspaceName: "Workspace A",
  })),
  requireRole: vi.fn(),
}));

vi.mock("@/services/order.service", async () => {
  const { z } = await import("zod");

  return {
    listOrders: vi.fn(async () => ({
      items: [],
      pagination: { page: 1, limit: 20, total: 0, totalPages: 0 },
    })),
    getOrder: vi.fn(async () => ({ id: "order-1" })),
    createOrderFromAcceptedRevision: vi.fn(async () => ({ id: "order-1" })),
    updateOrder: vi.fn(async () => ({ id: "order-1" })),
    orderListQuerySchema: z.any(),
    orderConvertSchema: z.any(),
    orderUpdateSchema: z.any(),
  };
});

import { GET as listOrdersRoute, POST as createOrderRoute } from "@/app/api/orders/route";
import {
  GET as getOrderRoute,
  PATCH as updateOrderRoute,
} from "@/app/api/orders/[id]/route";

const ORDER_RATE_KEY = "orders:user:order-admin";

function request(path: string, init?: ConstructorParameters<typeof NextRequest>[1]) {
  return new NextRequest(`http://localhost:3000${path}`, {
    ...init,
    headers: {
      "x-forwarded-for": "203.0.113.10",
      ...(init?.headers ?? {}),
    },
  });
}

function exhaustOrderBucket() {
  for (let i = 0; i < 100; i += 1) {
    expect(rateLimit(ORDER_RATE_KEY, 100, 60_000).allowed).toBe(true);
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
  expect(response.headers.get("Retry-After")).toBe(
    String(json.error.details?.retryAfterSeconds),
  );
}

describe("Order API rate limits", () => {
  beforeEach(() => {
    resetRateLimitStore();
    vi.clearAllMocks();
  });

  it("allows GET /api/orders below the authenticated-user limit", async () => {
    const response = await listOrdersRoute(request("/api/orders"));

    expect(response.status).toBe(200);
    expect(response.headers.get("Retry-After")).toBeNull();
  });

  it("returns 429 and Retry-After for GET /api/orders", async () => {
    exhaustOrderBucket();

    await expectRateLimited(await listOrdersRoute(request("/api/orders")));
  });

  it("returns 429 and Retry-After for POST /api/orders", async () => {
    exhaustOrderBucket();

    await expectRateLimited(
      await createOrderRoute(
        request("/api/orders", {
          method: "POST",
          headers: { "content-type": "application/json", origin: "http://localhost:3000" },
          body: "{}",
        }),
      ),
    );
  });

  it("returns 429 and Retry-After for GET /api/orders/:id", async () => {
    exhaustOrderBucket();

    await expectRateLimited(
      await getOrderRoute(request("/api/orders/order-1"), {
        params: Promise.resolve({ id: "order-1" }),
      }),
    );
  });

  it("returns 429 and Retry-After for PATCH /api/orders/:id", async () => {
    exhaustOrderBucket();

    await expectRateLimited(
      await updateOrderRoute(
        request("/api/orders/order-1", {
          method: "PATCH",
          headers: { "content-type": "application/json", origin: "http://localhost:3000" },
          body: "{}",
        }),
        { params: Promise.resolve({ id: "order-1" }) },
      ),
    );
  });
});
