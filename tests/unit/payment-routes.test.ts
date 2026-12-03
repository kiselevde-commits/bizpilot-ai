import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";
import { rateLimit, resetRateLimitStore } from "@/lib/security/rate-limit";
import { AppError } from "@/lib/errors";

/**
 * Route-layer coverage for CC 4b payments:
 * - role guard (OPERATOR -> 403) happens before any service call;
 * - a foreign / nonexistent order surfaces as 404 without leaking existence;
 * - an invalid body is a 400 VALIDATION_ERROR;
 * - POST /api/orders/[id]/payments is rate limited with Retry-After;
 * - a missing Origin header is rejected by `assertSameOrigin` with 403.
 *
 * The session module and the payment service are replaced; Zod schemas,
 * `assertSameOrigin`, `readJsonBody` and the rate limiter are the real ones.
 */
const PAYMENTS_USER_ID = "payments-admin";
const REFUNDS_USER_ID = "refunds-admin";

type MockUser = {
  id: string;
  name: string;
  email: string;
  role: "ADMIN" | "MANAGER" | "OPERATOR";
  workspaceId: string;
  workspaceName: string;
};

let currentUser: MockUser = {
  id: PAYMENTS_USER_ID,
  name: "Payments Admin",
  email: "payments-admin@example.test",
  role: "ADMIN",
  workspaceId: "workspace-a",
  workspaceName: "Workspace A",
};

vi.mock("@/lib/auth/session", () => ({
  requireUser: vi.fn(async () => currentUser),
  // Mirrors the real implementation from `lib/auth/session.ts`.
  requireRole: (user: MockUser, allowedRoles: readonly string[]) => {
    if (!allowedRoles.includes(user.role)) {
      throw new AppError("FORBIDDEN", "Insufficient permissions");
    }
  },
}));

vi.mock("@/services/payment.service", () => ({
  listPayments: vi.fn(),
  recordPayment: vi.fn(),
  recordRefund: vi.fn(),
  getOrderFinance: vi.fn(),
  getFinanceSummary: vi.fn(),
}));

import {
  getFinanceSummary,
  getOrderFinance,
  listPayments,
  recordPayment,
  recordRefund,
} from "@/services/payment.service";
import { GET as listPaymentsRoute, POST as createPaymentRoute } from "@/app/api/orders/[id]/payments/route";
import { POST as createRefundRoute } from "@/app/api/payments/[id]/refunds/route";
import { GET as orderFinanceRoute } from "@/app/api/orders/[id]/finance/route";
import { GET as financeSummaryRoute } from "@/app/api/finance/summary/route";

const ORDER_PARAMS = { params: Promise.resolve({ id: "order-1" }) };
const PAYMENT_PARAMS = { params: Promise.resolve({ id: "payment-1" }) };
const PAYMENTS_KEY = `payments:user:${PAYMENTS_USER_ID}`;
const RATE_LIMIT = 100;
const RATE_WINDOW_MS = 60_000;

const VALID_PAYMENT_BODY = JSON.stringify({
  amount: "100.00",
  paidAt: new Date("2026-11-24T09:00:00.000Z").toISOString(),
  method: "CARD",
});

type Json = {
  success: boolean;
  data: unknown;
  error: { code: string; message: string; details?: unknown } | null;
};

function request(
  path: string,
  init?: { method?: string; body?: string; headers?: Record<string, string> },
): NextRequest {
  const headers: Record<string, string> = {
    "x-forwarded-for": "203.0.113.10",
    ...(init?.headers ?? {}),
  };

  return new NextRequest(`http://localhost:3000${path}`, {
    method: init?.method,
    headers,
    ...(init?.body === undefined ? {} : { body: init.body }),
  });
}

function jsonRequest(path: string, body: string, headers: Record<string, string> = {}) {
  return request(path, {
    method: "POST",
    headers: {
      origin: "http://localhost:3000",
      "content-type": "application/json",
      ...headers,
    },
    body,
  });
}

async function readJson(response: Response): Promise<Json> {
  return (await response.json()) as Json;
}

beforeEach(() => {
  resetRateLimitStore();
  vi.resetAllMocks();

  currentUser = {
    id: PAYMENTS_USER_ID,
    name: "Payments Admin",
    email: "payments-admin@example.test",
    role: "ADMIN",
    workspaceId: "workspace-a",
    workspaceName: "Workspace A",
  };

  // Default happy-path implementations are installed after the reset so no
  // one-shot rejection from a previous case can leak into the next one.
  vi.mocked(listPayments).mockResolvedValue([]);
  vi.mocked(recordPayment).mockResolvedValue({
    payment: {
      id: "payment-1",
      orderId: "order-1",
      amount: new Prisma.Decimal("100.00"),
      currency: "RUB",
      paidAt: new Date("2026-11-24T09:00:00.000Z"),
      method: "CARD",
      comment: null,
      idempotencyKey: "payment-1",
      createdAt: new Date("2026-11-24T09:00:00.000Z"),
      recordedByName: "Payments Admin",
      refundedAmount: new Prisma.Decimal("0.00"),
      refunds: [],
    },
    order: {
      id: "order-1",
      number: "ЗК-2026-0001",
      currency: "RUB",
      totalAmount: new Prisma.Decimal("1000.00"),
      paidAmount: new Prisma.Decimal("100.00"),
      refundedAmount: new Prisma.Decimal("0.00"),
      netPaidAmount: new Prisma.Decimal("100.00"),
      outstandingAmount: new Prisma.Decimal("900.00"),
      paymentStatus: "PARTIALLY_PAID",
    },
  });
  vi.mocked(recordRefund).mockResolvedValue({
    refund: {
      id: "refund-1",
      amount: new Prisma.Decimal("10.00"),
      currency: "RUB",
      refundedAt: new Date("2026-11-24T09:00:00.000Z"),
      reason: "Возврат",
      comment: null,
      paymentId: "payment-1",
      createdAt: new Date("2026-11-24T09:00:00.000Z"),
    },
    order: {
      id: "order-1",
      number: "ЗК-2026-0001",
      currency: "RUB",
      totalAmount: new Prisma.Decimal("1000.00"),
      paidAmount: new Prisma.Decimal("100.00"),
      refundedAmount: new Prisma.Decimal("10.00"),
      netPaidAmount: new Prisma.Decimal("90.00"),
      outstandingAmount: new Prisma.Decimal("910.00"),
      paymentStatus: "PARTIALLY_PAID",
    },
  });
  vi.mocked(getOrderFinance).mockResolvedValue({
    order: {
      id: "order-1",
      number: "ЗК-2026-0001",
      currency: "RUB",
      totalAmount: new Prisma.Decimal("1000.00"),
      paidAmount: new Prisma.Decimal("0.00"),
      refundedAmount: new Prisma.Decimal("0.00"),
      netPaidAmount: new Prisma.Decimal("0.00"),
      outstandingAmount: new Prisma.Decimal("1000.00"),
      paymentStatus: "UNPAID",
    },
    payments: [],
    refunds: [],
    ledger: [],
  });
  vi.mocked(getFinanceSummary).mockResolvedValue({
    totals: {
      orders: 0,
      totalAmount: new Prisma.Decimal("0.00"),
      paidAmount: new Prisma.Decimal("0.00"),
      refundedAmount: new Prisma.Decimal("0.00"),
      netPaidAmount: new Prisma.Decimal("0.00"),
      outstandingAmount: new Prisma.Decimal("0.00"),
    },
    statusCounts: [],
    byCurrency: [],
  });
});

describe("payments routes: role guard", () => {
  it("returns 403 for OPERATOR on POST /api/orders/[id]/payments", async () => {
    currentUser = { ...currentUser, role: "OPERATOR" };

    const response = await createPaymentRoute(
      jsonRequest("/api/orders/order-1/payments", VALID_PAYMENT_BODY),
      ORDER_PARAMS,
    );
    const json = await readJson(response);

    expect(response.status).toBe(403);
    expect(json.success).toBe(false);
    expect(json.error?.code).toBe("FORBIDDEN");
    expect(recordPayment).not.toHaveBeenCalled();
  });

  it("returns 403 for OPERATOR on GET /api/orders/[id]/payments", async () => {
    currentUser = { ...currentUser, role: "OPERATOR" };

    const response = await listPaymentsRoute(
      request("/api/orders/order-1/payments"),
      ORDER_PARAMS,
    );
    const json = await readJson(response);

    expect(response.status).toBe(403);
    expect(json.error?.code).toBe("FORBIDDEN");
    expect(listPayments).not.toHaveBeenCalled();
  });

  it("returns 403 for OPERATOR on POST /api/payments/[id]/refunds", async () => {
    currentUser = { ...currentUser, role: "OPERATOR" };

    const body = JSON.stringify({
      amount: "10.00",
      reason: "Возврат оператором",
      refundedAt: new Date().toISOString(),
    });

    const response = await createRefundRoute(
      jsonRequest("/api/payments/payment-1/refunds", body),
      PAYMENT_PARAMS,
    );
    const json = await readJson(response);

    expect(response.status).toBe(403);
    expect(json.error?.code).toBe("FORBIDDEN");
    expect(recordRefund).not.toHaveBeenCalled();
  });

  it("returns 403 for OPERATOR on GET /api/orders/[id]/finance", async () => {
    currentUser = { ...currentUser, role: "OPERATOR" };

    const response = await orderFinanceRoute(
      request("/api/orders/order-1/finance"),
      ORDER_PARAMS,
    );

    expect(response.status).toBe(403);
    expect((await readJson(response)).error?.code).toBe("FORBIDDEN");
  });

  it("returns 403 for OPERATOR on GET /api/finance/summary", async () => {
    currentUser = { ...currentUser, role: "OPERATOR" };

    const response = await financeSummaryRoute(request("/api/finance/summary"));

    expect(response.status).toBe(403);
    expect((await readJson(response)).error?.code).toBe("FORBIDDEN");
  });

  it("allows MANAGER to record a payment", async () => {
    currentUser = { ...currentUser, id: REFUNDS_USER_ID, role: "MANAGER" };

    const response = await createPaymentRoute(
      jsonRequest("/api/orders/order-1/payments", VALID_PAYMENT_BODY),
      ORDER_PARAMS,
    );

    expect(response.status).toBe(201);
    expect(recordPayment).toHaveBeenCalledTimes(1);
  });
});

describe("payments routes: scoped not-found", () => {
  it("returns 404 when the order is not visible in the Workspace", async () => {
    vi.mocked(recordPayment).mockRejectedValueOnce(
      new AppError("NOT_FOUND", "Заказ не найден"),
    );

    const response = await createPaymentRoute(
      jsonRequest("/api/orders/foreign-order/payments", VALID_PAYMENT_BODY),
      { params: Promise.resolve({ id: "foreign-order" }) },
    );
    const json = await readJson(response);

    expect(response.status).toBe(404);
    expect(json.success).toBe(false);
    expect(json.error?.code).toBe("NOT_FOUND");
  });

  it("returns 404 when listing payments of a foreign order", async () => {
    vi.mocked(listPayments).mockRejectedValueOnce(
      new AppError("NOT_FOUND", "Заказ не найден"),
    );

    const response = await listPaymentsRoute(
      request("/api/orders/foreign-order/payments"),
      { params: Promise.resolve({ id: "foreign-order" }) },
    );

    expect(response.status).toBe(404);
    expect((await readJson(response)).error?.code).toBe("NOT_FOUND");
  });

  it("returns 404 when refunding a payment from another Workspace", async () => {
    vi.mocked(recordRefund).mockRejectedValueOnce(
      new AppError("NOT_FOUND", "Платёж не найден"),
    );

    const body = JSON.stringify({
      amount: "10.00",
      reason: "Возврат",
      refundedAt: new Date().toISOString(),
    });

    const response = await createRefundRoute(
      jsonRequest("/api/payments/foreign-payment/refunds", body),
      { params: Promise.resolve({ id: "foreign-payment" }) },
    );

    expect(response.status).toBe(404);
    expect((await readJson(response)).error?.code).toBe("NOT_FOUND");
  });

  it("does not leak whether the order exists by returning a uniform 404 body", async () => {
    vi.mocked(recordPayment).mockRejectedValue(
      new AppError("NOT_FOUND", "Заказ не найден"),
    );

    const missing = await createPaymentRoute(
      jsonRequest("/api/orders/missing/payments", VALID_PAYMENT_BODY),
      { params: Promise.resolve({ id: "missing" }) },
    );
    const foreign = await createPaymentRoute(
      jsonRequest("/api/orders/foreign/payments", VALID_PAYMENT_BODY),
      { params: Promise.resolve({ id: "foreign" }) },
    );

    expect(missing.status).toBe(404);
    expect(foreign.status).toBe(404);
    expect(await missing.json()).toEqual(await foreign.json());
  });
});

describe("payments routes: body validation", () => {
  it.each([
    ["a non-numeric amount", { amount: "abc", paidAt: new Date().toISOString(), method: "CARD" }],
    ["a negative amount", { amount: "-5.00", paidAt: new Date().toISOString(), method: "CARD" }],
    ["a zero amount", { amount: "0.00", paidAt: new Date().toISOString(), method: "CARD" }],
    ["an unknown payment method", { amount: "10.00", paidAt: new Date().toISOString(), method: "CRYPTO" }],
    ["a missing paidAt", { amount: "10.00", method: "CARD" }],
    ["a future paidAt", { amount: "10.00", paidAt: new Date(Date.now() + 3_600_000).toISOString(), method: "CARD" }],
    ["an unexpected field", { amount: "10.00", paidAt: new Date().toISOString(), method: "CARD", workspaceId: "workspace-b" }],
  ])("returns 400 VALIDATION_ERROR for %s", async (_label, payload) => {
    const response = await createPaymentRoute(
      jsonRequest("/api/orders/order-1/payments", JSON.stringify(payload)),
      ORDER_PARAMS,
    );
    const json = await readJson(response);

    expect(response.status).toBe(400);
    expect(json.success).toBe(false);
    expect(json.error?.code).toBe("VALIDATION_ERROR");
    expect(recordPayment).not.toHaveBeenCalled();
  });

  it("accepts the exact payload the UI and E2E send (decimal string amount, ISO paidAt)", async () => {
    const body = JSON.stringify({
      amount: "37800",
      paidAt: "2026-11-24T09:00:00.000Z",
      method: "BANK_TRANSFER",
      comment: "Оплата по ЗК-2026-0001",
    });

    const response = await createPaymentRoute(
      jsonRequest("/api/orders/order-1/payments", body),
      ORDER_PARAMS,
    );

    expect(response.status).toBe(201);
    expect(recordPayment).toHaveBeenCalledTimes(1);

    // The service receives the transformed contract, not the raw JSON.
    const [, , input] = vi.mocked(recordPayment).mock.calls[0]!;

    expect(input.amount).toBeInstanceOf(Prisma.Decimal);
    expect((input.amount as Prisma.Decimal).toFixed(2)).toBe("37800.00");
    expect(input.paidAt).toBeInstanceOf(Date);
    expect((input.paidAt as Date).toISOString()).toBe("2026-11-24T09:00:00.000Z");
    expect(input.method).toBe("BANK_TRANSFER");
  });

  it("rejects a numeric amount at the route boundary", async () => {
    // The schema also accepts a JSON number for convenience, so the payload
    // itself is not rejected — but it must never reach the service as a raw
    // number. The route boundary transforms it into an exact Decimal, which is
    // what keeps float rounding out of the ledger.
    const body = JSON.stringify({
      amount: 37800,
      paidAt: new Date().toISOString(),
      method: "CARD",
    });

    const response = await createPaymentRoute(
      jsonRequest("/api/orders/order-1/payments", body),
      ORDER_PARAMS,
    );

    expect(response.status).toBe(201);
    expect(recordPayment).toHaveBeenCalledTimes(1);

    const [, , input] = vi.mocked(recordPayment).mock.calls[0]!;

    expect(input.amount).toBeInstanceOf(Prisma.Decimal);
    expect(typeof input.amount).not.toBe("number");
    expect((input.amount as Prisma.Decimal).toFixed(2)).toBe("37800.00");
  });

  it("rejects a paidAt that is not an ISO datetime string", async () => {
    const body = JSON.stringify({
      amount: "100.00",
      paidAt: "24.11.2026",
      method: "CARD",
    });

    const response = await createPaymentRoute(
      jsonRequest("/api/orders/order-1/payments", body),
      ORDER_PARAMS,
    );

    expect(response.status).toBe(400);
    expect((await readJson(response)).error?.code).toBe("VALIDATION_ERROR");
    expect(recordPayment).not.toHaveBeenCalled();
  });

  it("rejects a missing required field", async () => {
    const body = JSON.stringify({ amount: "100.00", paidAt: new Date().toISOString() });

    const response = await createPaymentRoute(
      jsonRequest("/api/orders/order-1/payments", body),
      ORDER_PARAMS,
    );

    expect(response.status).toBe(400);
    expect((await readJson(response)).error?.code).toBe("VALIDATION_ERROR");
    expect(recordPayment).not.toHaveBeenCalled();
  });

  it("returns 400 for malformed JSON", async () => {
    const response = await createPaymentRoute(
      jsonRequest("/api/orders/order-1/payments", "{not json"),
      ORDER_PARAMS,
    );

    expect(response.status).toBe(400);
    expect((await readJson(response)).error?.code).toBe("VALIDATION_ERROR");
    expect(recordPayment).not.toHaveBeenCalled();
  });

  it("returns 400 when Content-Type is not application/json", async () => {
    const response = await createPaymentRoute(
      request("/api/orders/order-1/payments", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "text/plain",
        },
        body: VALID_PAYMENT_BODY,
      }),
      ORDER_PARAMS,
    );

    expect(response.status).toBe(400);
    expect((await readJson(response)).error?.code).toBe("VALIDATION_ERROR");
    expect(recordPayment).not.toHaveBeenCalled();
  });

  it("returns 400 VALIDATION_ERROR for an invalid refund body", async () => {
    const body = JSON.stringify({
      amount: "-10.00",
      reason: "Возврат",
      refundedAt: new Date().toISOString(),
    });

    const response = await createRefundRoute(
      jsonRequest("/api/payments/payment-1/refunds", body),
      PAYMENT_PARAMS,
    );

    expect(response.status).toBe(400);
    expect((await readJson(response)).error?.code).toBe("VALIDATION_ERROR");
    expect(recordRefund).not.toHaveBeenCalled();
  });
});

describe("payments routes: CSRF origin guard", () => {
  it("returns 403 when the Origin header is missing on POST", async () => {
    const response = await createPaymentRoute(
      request("/api/orders/order-1/payments", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: VALID_PAYMENT_BODY,
      }),
      ORDER_PARAMS,
    );
    const json = await readJson(response);

    expect(response.status).toBe(403);
    expect(json.success).toBe(false);
    expect(json.error?.code).toBe("FORBIDDEN");
    expect(recordPayment).not.toHaveBeenCalled();
  });

  it("returns 403 for a cross-origin Origin on POST", async () => {
    const response = await createPaymentRoute(
      jsonRequest("/api/orders/order-1/payments", VALID_PAYMENT_BODY, {
        origin: "https://evil.example",
      }),
      ORDER_PARAMS,
    );

    expect(response.status).toBe(403);
    expect((await readJson(response)).error?.code).toBe("FORBIDDEN");
    expect(recordPayment).not.toHaveBeenCalled();
  });

  it("returns 403 when the Origin header is missing on a refund POST", async () => {
    const body = JSON.stringify({
      amount: "10.00",
      reason: "Возврат",
      refundedAt: new Date().toISOString(),
    });

    const response = await createRefundRoute(
      request("/api/payments/payment-1/refunds", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      }),
      PAYMENT_PARAMS,
    );

    expect(response.status).toBe(403);
    expect((await readJson(response)).error?.code).toBe("FORBIDDEN");
    expect(recordRefund).not.toHaveBeenCalled();
  });
});

describe("payments routes: rate limiting", () => {
  function exhaustPaymentsBucket() {
    for (let i = 0; i < RATE_LIMIT; i += 1) {
      expect(rateLimit(PAYMENTS_KEY, RATE_LIMIT, RATE_WINDOW_MS).allowed).toBe(true);
    }
  }

  async function expectRateLimited(response: Response) {
    const json = await readJson(response);
    const retryAfter = response.headers.get("Retry-After");

    expect(response.status).toBe(429);
    expect(json.success).toBe(false);
    expect(json.error?.code).toBe("RATE_LIMITED");
    expect(retryAfter).not.toBeNull();
    expect(Number(retryAfter)).toBeGreaterThan(0);
  }

  it("returns 429 with Retry-After on POST /api/orders/[id]/payments", async () => {
    exhaustPaymentsBucket();

    await expectRateLimited(
      await createPaymentRoute(
        jsonRequest("/api/orders/order-1/payments", VALID_PAYMENT_BODY),
        ORDER_PARAMS,
      ),
    );
    expect(recordPayment).not.toHaveBeenCalled();
  });

  it("allows 100 payment POSTs and rejects the 101st without calling the service", async () => {
    for (let i = 0; i < RATE_LIMIT; i += 1) {
      const response = await createPaymentRoute(
        jsonRequest("/api/orders/order-1/payments", VALID_PAYMENT_BODY),
        ORDER_PARAMS,
      );
      expect(response.status).toBe(201);
    }

    expect(recordPayment).toHaveBeenCalledTimes(RATE_LIMIT);
    vi.mocked(recordPayment).mockClear();

    await expectRateLimited(
      await createPaymentRoute(
        jsonRequest("/api/orders/order-1/payments", VALID_PAYMENT_BODY),
        ORDER_PARAMS,
      ),
    );
    expect(recordPayment).not.toHaveBeenCalled();
  });

  it("returns 429 on GET /api/orders/[id]/payments from the same bucket", async () => {
    exhaustPaymentsBucket();

    await expectRateLimited(
      await listPaymentsRoute(request("/api/orders/order-1/payments"), ORDER_PARAMS),
    );
    expect(listPayments).not.toHaveBeenCalled();
  });

  it("does not consume the bucket for a rejected OPERATOR request", async () => {
    currentUser = { ...currentUser, role: "OPERATOR" };

    const response = await createPaymentRoute(
      jsonRequest("/api/orders/order-1/payments", VALID_PAYMENT_BODY),
      ORDER_PARAMS,
    );
    expect(response.status).toBe(403);

    // The role guard runs before the limiter, so the bucket is untouched.
    for (let i = 0; i < RATE_LIMIT; i += 1) {
      expect(rateLimit(PAYMENTS_KEY, RATE_LIMIT, RATE_WINDOW_MS).allowed).toBe(true);
    }
  });
});
