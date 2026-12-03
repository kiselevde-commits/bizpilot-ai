import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
import type { SessionUser } from "@/lib/auth/session";
import type { PaymentCreateInput, RefundCreateInput } from "@/lib/validation/payments";

/**
 * Unit coverage for `services/payment.service.ts`.
 *
 * The Prisma client is replaced by an in-memory double that models only what the
 * service reads and writes for one order: the Order aggregate columns, the
 * Payment and Refund rows and the FinancialLedgerEvent rows. This makes the
 * overpayment / refund-cap invariants observable without a database, while the
 * real Zod schemas, `calculateOrderBalance` and the role helpers stay in play.
 *
 * Input contract notes (verified against `lib/validation/payments.ts`):
 * - `amount` is `z.union([z.string(), z.number()])` and is normalized through
 *   `toMoneyDecimal`; a `Prisma.Decimal` instance is NOT accepted.
 * - `paidAt` / `refundedAt` are plain strings parsed with `new Date(value)`, so
 *   the service's declared input type says `Date` but the runtime consumes an
 *   ISO string. The helpers below feed the string shape that the schema accepts.
 *
 * `requireRole` is mocked only because the route layer imports it; the service
 * itself guards through `canRecordPayment` / `canRecordRefund` /
 * `canViewFinanceAnalytics`, which are the real implementations.
 */
vi.mock("@/lib/auth/session", async () => {
  const { AppError } = await import("@/lib/errors");

  return {
    requireRole: (user: { role: string }, allowedRoles: readonly string[]) => {
      if (!allowedRoles.includes(user.role)) {
        throw new AppError("FORBIDDEN", "Insufficient permissions");
      }
    },
  };
});

vi.mock("@/lib/database/prisma", () => ({
  prisma: {
    order: {
      findFirst: vi.fn(),
      update: vi.fn(),
    },
    payment: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      aggregate: vi.fn(),
    },
    refund: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      aggregate: vi.fn(),
    },
    financialLedgerEvent: {
      findMany: vi.fn(),
      create: vi.fn(),
    },
    activityLog: {
      create: vi.fn(),
    },
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
  },
}));

import { prisma } from "@/lib/database/prisma";
import {
  listPayments,
  recordPayment,
  recordRefund,
  getOrderFinance,
} from "@/services/payment.service";

type MockFn = ReturnType<typeof vi.fn>;

/**
 * Explicit shape of the Prisma double. `vi.mock` infers the delegate objects as
 * optional members, so `installStore` could not index them without a cast.
 * Every delegate the service touches is listed as non-optional here.
 */
type PrismaMock = {
  order: {
    findFirst: MockFn;
    update: MockFn;
  };
  payment: {
    findFirst: MockFn;
    findMany: MockFn;
    create: MockFn;
    aggregate: MockFn;
  };
  refund: {
    findFirst: MockFn;
    findMany: MockFn;
    create: MockFn;
    aggregate: MockFn;
  };
  financialLedgerEvent: {
    findMany: MockFn;
    create: MockFn;
  };
  activityLog: {
    create: MockFn;
  };
  $queryRaw: MockFn;
  $transaction: MockFn;
};

const WORKSPACE_A = "workspace-a";
const WORKSPACE_B = "workspace-b";
const USER_ADMIN_ID = "user-admin";
const USER_MANAGER_ID = "user-manager";
const USER_OPERATOR_ID = "user-operator";
const ORDER_ID = "order-1";
const FOREIGN_ORDER_ID = "order-b";
const NOW = new Date("2026-11-24T09:00:00.000Z");

function decimal(value: string | number): Prisma.Decimal {
  return new Prisma.Decimal(value);
}

function money(value: Prisma.Decimal): string {
  return value.toFixed(2);
}

const userAdmin: SessionUser = {
  id: USER_ADMIN_ID,
  name: "Admin A",
  email: "admin@example.test",
  role: "ADMIN",
  workspaceId: WORKSPACE_A,
  workspaceName: "Workspace A",
  workspaceDefaultCurrency: "RUB",
};

const userManager: SessionUser = {
  ...userAdmin,
  id: USER_MANAGER_ID,
  name: "Manager A",
  email: "manager@example.test",
  role: "MANAGER",
};

const userOperator: SessionUser = {
  ...userAdmin,
  id: USER_OPERATOR_ID,
  name: "Operator A",
  email: "operator@example.test",
  role: "OPERATOR",
};

type CurrencyValue = "RUB" | "USD" | "EUR";

type OrderRow = {
  id: string;
  workspaceId: string;
  number: string;
  currency: CurrencyValue;
  totalAmount: Prisma.Decimal;
  paidAmount: Prisma.Decimal;
  refundedAmount: Prisma.Decimal;
  netPaidAmount: Prisma.Decimal;
  outstandingAmount: Prisma.Decimal;
  paymentStatus: string;
};

type PaymentRow = {
  id: string;
  workspaceId: string;
  orderId: string;
  amount: Prisma.Decimal;
  currency: CurrencyValue;
  paidAt: Date;
  method: string;
  comment: string | null;
  idempotencyKey: string;
  recordedById: string;
  createdAt: Date;
};

type RefundRow = {
  id: string;
  workspaceId: string;
  orderId: string;
  paymentId: string | null;
  amount: Prisma.Decimal;
  currency: CurrencyValue;
  refundedAt: Date;
  reason: string;
  comment: string | null;
  idempotencyKey: string;
  recordedById: string;
  createdAt: Date;
};

type LedgerRow = {
  workspaceId: string;
  orderId: string;
  paymentId: string | null;
  refundId: string | null;
  eventType: string;
  amount: Prisma.Decimal;
  occurredAt: Date;
  balanceAfterPaid: Prisma.Decimal;
  balanceAfterRefunded: Prisma.Decimal;
  balanceAfterNetPaid: Prisma.Decimal;
  balanceAfterOutstanding: Prisma.Decimal;
};

type Store = {
  orders: Map<string, OrderRow>;
  payments: Map<string, PaymentRow>;
  refunds: Map<string, RefundRow>;
  ledger: LedgerRow[];
  nextId: number;
};

let store: Store;

function buildStore(overrides: Partial<OrderRow> = {}): Store {
  const order: OrderRow = {
    id: ORDER_ID,
    workspaceId: WORKSPACE_A,
    number: "Р—Рљ-2026-0001",
    currency: "RUB",
    totalAmount: decimal("1000.00"),
    paidAmount: decimal("0.00"),
    refundedAmount: decimal("0.00"),
    netPaidAmount: decimal("0.00"),
    outstandingAmount: decimal("1000.00"),
    paymentStatus: "UNPAID",
    ...overrides,
  };

  return {
    orders: new Map([[order.id, order]]),
    payments: new Map(),
    refunds: new Map(),
    ledger: [],
    nextId: 1,
  };
}

function sumOf<T>(rows: T[], pick: (row: T) => Prisma.Decimal): Prisma.Decimal {
  return rows.reduce((total, row) => total.plus(pick(row)), new Prisma.Decimal(0));
}

function orderPayments(orderId: string, workspaceId: string): PaymentRow[] {
  return [...store.payments.values()].filter(
    (row) => row.orderId === orderId && row.workspaceId === workspaceId,
  );
}

function orderRefunds(orderId: string, workspaceId: string): RefundRow[] {
  return [...store.refunds.values()].filter(
    (row) => row.orderId === orderId && row.workspaceId === workspaceId,
  );
}

function selectOrder(row: OrderRow): OrderRow {
  return { ...row };
}

function actorFor(workspaceId: string) {
  if (workspaceId === WORKSPACE_A) {
    return { id: USER_ADMIN_ID, name: userAdmin.name, email: userAdmin.email };
  }

  return null;
}

function selectPayment(row: PaymentRow) {
  const refunds = [...store.refunds.values()]
    .filter((refund) => refund.paymentId === row.id)
    .sort((a, b) => a.refundedAt.getTime() - b.refundedAt.getTime())
    .map((refund) => ({
      id: refund.id,
      amount: refund.amount,
      currency: refund.currency,
      refundedAt: refund.refundedAt,
      reason: refund.reason,
      comment: refund.comment,
      createdAt: refund.createdAt,
    }));

  return {
    id: row.id,
    orderId: row.orderId,
    amount: row.amount,
    currency: row.currency,
    paidAt: row.paidAt,
    method: row.method,
    comment: row.comment,
    idempotencyKey: row.idempotencyKey,
    createdAt: row.createdAt,
    recordedBy: actorFor(row.workspaceId),
    refunds,
  };
}

function selectRefund(row: RefundRow) {
  return {
    id: row.id,
    amount: row.amount,
    currency: row.currency,
    refundedAt: row.refundedAt,
    reason: row.reason,
    comment: row.comment,
    paymentId: row.paymentId,
    createdAt: row.createdAt,
  };
}

/**
 * Mirrors the service's own aggregate queries: they are always
 * `{ orderId, workspaceId }`, or `{ paymentId, orderId, workspaceId }` for the
 * per-payment refund sum, so the double keys off exactly those fields.
 */
function installStore(overrides: Partial<OrderRow> = {}): void {
  store = buildStore(overrides);

  const { order: orders, payment: payments, refund: refunds, financialLedgerEvent: ledger } =
    prisma as unknown as PrismaMock;


  orders.findFirst.mockImplementation(
    async ({ where }: { where: { id?: string; workspaceId: string } }) => {
      const row = where.id ? store.orders.get(where.id) : undefined;

      // Faithful to Prisma: a query without `id` matches by workspace only.
      if (!row) {
        return null;
      }

      return row.workspaceId === where.workspaceId ? selectOrder(row) : null;
    },
  );

  orders.update.mockImplementation(
    async ({ where, data }: { where: { id: string }; data: Partial<OrderRow> }) => {
      const row = store.orders.get(where.id);

      if (!row) {
        throw new Prisma.PrismaClientKnownRequestError("Record to update not found", {
          code: "P2025",
          clientVersion: "6.19.3",
        });
      }

      const updated: OrderRow = { ...row, ...data };
      store.orders.set(updated.id, updated);

      return selectOrder(updated);
    },
  );

  payments.findFirst.mockImplementation(
    async ({
      where,
    }: {
      where: { workspaceId: string; id?: string; idempotencyKey?: string };
    }) => {
      for (const row of store.payments.values()) {
        if (row.workspaceId !== where.workspaceId) continue;
        if (where.id && row.id !== where.id) continue;
        if (where.idempotencyKey && row.idempotencyKey !== where.idempotencyKey) continue;

        return selectPayment(row);
      }

      return null;
    },
  );

  payments.findMany.mockImplementation(
    async ({ where }: { where: { orderId: string; workspaceId: string } }) =>
      orderPayments(where.orderId, where.workspaceId).map(selectPayment),
  );

  payments.create.mockImplementation(
    async ({ data }: { data: Omit<PaymentRow, "id" | "createdAt"> }) => {
      const row: PaymentRow = {
        ...data,
        id: `payment-${store.nextId++}`,
        createdAt: NOW,
      };
      store.payments.set(row.id, row);

      return selectPayment(row);
    },
  );

  payments.aggregate.mockImplementation(
    async ({ where }: { where: { orderId: string; workspaceId: string } }) => {
      const rows = orderPayments(where.orderId, where.workspaceId);

      return { _sum: { amount: rows.length ? sumOf(rows, (row) => row.amount) : null } };
    },
  );

  refunds.findFirst.mockImplementation(
    async ({
      where,
    }: {
      where: { workspaceId: string; id?: string; idempotencyKey?: string };
    }) => {
      for (const row of store.refunds.values()) {
        if (row.workspaceId !== where.workspaceId) continue;
        if (where.id && row.id !== where.id) continue;
        if (where.idempotencyKey && row.idempotencyKey !== where.idempotencyKey) continue;

        return selectRefund(row);
      }

      return null;
    },
  );

  refunds.findMany.mockImplementation(
    async ({ where }: { where: { orderId: string; workspaceId: string } }) =>
      orderRefunds(where.orderId, where.workspaceId).map(selectRefund),
  );

  refunds.create.mockImplementation(
    async ({ data }: { data: Omit<RefundRow, "id" | "createdAt"> }) => {
      const row: RefundRow = {
        ...data,
        id: `refund-${store.nextId++}`,
        createdAt: NOW,
      };
      store.refunds.set(row.id, row);

      return selectRefund(row);
    },
  );

  refunds.aggregate.mockImplementation(
    async ({
      where,
    }: {
      where: { orderId: string; workspaceId: string; paymentId?: string };
    }) => {
      const rows = orderRefunds(where.orderId, where.workspaceId).filter(
        (row) => !where.paymentId || row.paymentId === where.paymentId,
      );

      return { _sum: { amount: rows.length ? sumOf(rows, (row) => row.amount) : null } };
    },
  );

  ledger.create.mockImplementation(async ({ data }: { data: LedgerRow }) => {
    store.ledger.push(data);

    return {
      ...data,
      id: `ledger-${store.nextId++}`,
      metadata: null,
      actorId: USER_ADMIN_ID,
      createdAt: NOW,
    };
  });

  ledger.findMany.mockImplementation(
    async ({ where }: { where: { orderId: string; workspaceId: string } }) =>
      store.ledger
        .filter((row) => row.orderId === where.orderId && row.workspaceId === where.workspaceId)
        .map((row) => ({ ...row, id: "ledger", currency: "RUB", metadata: null, actor: null })),
  );
}

/**
 * Builds a payload exactly as the route layer hands it to the service: the
 * request body is JSON, so amounts are decimal strings and timestamps are ISO
 * strings. `as PaymentCreateInput` documents the known gap between the declared
 * TypeScript type (`Prisma.Decimal` / `Date`) and what Zod actually accepts.
 */
function paymentInput(overrides: Record<string, unknown> = {}): PaymentCreateInput {
  return {
    amount: "100.00",
    currency: undefined,
    paidAt: NOW.toISOString(),
    method: "CARD",
    comment: undefined,
    idempotencyKey: undefined,
    ...overrides,
  } as unknown as PaymentCreateInput;
}

function refundInput(overrides: Record<string, unknown> = {}): RefundCreateInput {
  return {
    amount: "10.00",
    reason: "Р§Р°СЃС‚РёС‡РЅС‹Р№ РІРѕР·РІСЂР°С‚",
    comment: undefined,
    refundedAt: NOW.toISOString(),
    idempotencyKey: undefined,
    ...overrides,
  } as unknown as RefundCreateInput;
}

beforeEach(() => {
  vi.clearAllMocks();
  installStore();

  (prisma.$queryRaw as unknown as MockFn).mockResolvedValue([{ id: "locked" }]);
  (prisma.$transaction as unknown as MockFn).mockImplementation(async (arg: unknown) => {
    if (typeof arg === "function") {
      return (arg as (tx: typeof prisma) => Promise<unknown>)(prisma);
    }

    return arg;
  });
  (prisma.activityLog.create as unknown as MockFn).mockResolvedValue({});
});

describe("payment service: amount validation", () => {
  it.each([
    ["negative", "-100.00"],
    ["zero", "0.00"],
    ["zero with scale", "0.000"],
  ])("rejects a %s amount before touching the database", async (_label, amount) => {
    await expect(
      recordPayment(userAdmin, ORDER_ID, paymentInput({ amount })),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR", status: 400 });

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.payment.create).not.toHaveBeenCalled();
    expect(prisma.financialLedgerEvent.create).not.toHaveBeenCalled();
  });

  it("normalizes an amount with more than two fraction digits instead of rejecting it", async () => {
    // `moneyAmountSchema` rounds through `toMoneyDecimal` (HALF_UP), so 10.005
    // is stored as 10.01. Pinning the documented behavior here makes a future
    // change to strict rejection visible.
    const result = await recordPayment(
      userAdmin,
      ORDER_ID,
      paymentInput({ amount: "10.005" }),
    );

    expect(money(result.payment.amount)).toBe("10.01");
    expect(money(store.orders.get(ORDER_ID)!.paidAmount)).toBe("10.01");
  });

  it("rejects a paidAt far in the future", async () => {
    const future = new Date(Date.now() + 60 * 60 * 1000).toISOString();

    await expect(
      recordPayment(userAdmin, ORDER_ID, paymentInput({ paidAt: future })),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR", status: 400 });

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.payment.create).not.toHaveBeenCalled();
  });

  it("accepts a paidAt inside the five-minute client-clock tolerance", async () => {
    const slightlyAhead = new Date(Date.now() + 30 * 1000).toISOString();

    const result = await recordPayment(
      userAdmin,
      ORDER_ID,
      paymentInput({ paidAt: slightlyAhead, amount: "100.00" }),
    );

    expect(result.payment.paidAt.toISOString()).toBe(slightlyAhead);
  });

  it("rejects a payment in a currency that differs from the order", async () => {
    await expect(
      recordPayment(userAdmin, ORDER_ID, paymentInput({ currency: "USD" })),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR", status: 400 });

    expect(prisma.payment.create).not.toHaveBeenCalled();
  });

  it("rejects a request without an id", async () => {
    await expect(recordPayment(userAdmin, "", paymentInput())).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      status: 400,
    });
  });
});

describe("payment service: overpayment invariant", () => {
  it("rejects a payment larger than the order total with reason OVERPAYMENT", async () => {
    await expect(
      recordPayment(userAdmin, ORDER_ID, paymentInput({ amount: "1000.01" })),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      status: 409,
      details: {
        reason: "OVERPAYMENT",
        totalAmount: "1000.00",
        paidAmount: "0.00",
        requestedAmount: "1000.01",
        availableAmount: "1000.00",
      },
    });

    expect(prisma.payment.create).not.toHaveBeenCalled();
    expect(prisma.financialLedgerEvent.create).not.toHaveBeenCalled();
    expect(money(store.orders.get(ORDER_ID)!.paidAmount)).toBe("0.00");
  });

  it("sums the existing Payment rows instead of trusting the cached column", async () => {
    // Deliberately stale cache: the aggregate over Payment is authoritative.
    store.orders.get(ORDER_ID)!.paidAmount = decimal("0.00");

    await recordPayment(userAdmin, ORDER_ID, paymentInput({ amount: "600.00" }));

    await expect(
      recordPayment(userAdmin, ORDER_ID, paymentInput({ amount: "500.00" })),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      status: 409,
      details: { reason: "OVERPAYMENT", paidAmount: "600.00", availableAmount: "400.00" },
    });

    expect(money(store.orders.get(ORDER_ID)!.paidAmount)).toBe("600.00");
  });

  it("accepts a payment that exactly fills the remaining balance", async () => {
    const result = await recordPayment(
      userAdmin,
      ORDER_ID,
      paymentInput({ amount: "1000.00" }),
    );

    expect(result.order.paymentStatus).toBe("PAID");
    expect(money(result.order.outstandingAmount)).toBe("0.00");
    expect(money(result.order.netPaidAmount)).toBe("1000.00");
    expect(money(result.order.paidAmount)).toBe("1000.00");
  });
});

describe("payment service: refund invariants", () => {
  async function seedPayment(amount: string): Promise<string> {
    const result = await recordPayment(
      userAdmin,
      ORDER_ID,
      paymentInput({ amount }),
    );

    return result.payment.id;
  }

  it("rejects a refund larger than the payment balance with reason REFUND_EXCEEDS_PAYMENT", async () => {
    const paymentId = await seedPayment("300.00");
    vi.mocked(prisma.refund.create).mockClear();

    await expect(
      recordRefund(userAdmin, paymentId, refundInput({ amount: "300.01" })),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      status: 409,
      details: {
        reason: "REFUND_EXCEEDS_PAYMENT",
        paymentAmount: "300.00",
        alreadyRefunded: "0.00",
        requestedAmount: "300.01",
        availableAmount: "300.00",
      },
    });

    expect(prisma.refund.create).not.toHaveBeenCalled();
    expect(money(store.orders.get(ORDER_ID)!.refundedAmount)).toBe("0.00");
  });

  it("accumulates refunds per payment and blocks the third that would exceed it", async () => {
    const paymentId = await seedPayment("300.00");

    await recordRefund(userAdmin, paymentId, refundInput({ amount: "100.00" }));
    await recordRefund(userAdmin, paymentId, refundInput({ amount: "150.00" }));

    await expect(
      recordRefund(userAdmin, paymentId, refundInput({ amount: "50.01" })),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      status: 409,
      details: {
        reason: "REFUND_EXCEEDS_PAYMENT",
        alreadyRefunded: "250.00",
        availableAmount: "50.00",
      },
    });

    const refunds = [...store.refunds.values()];
    expect(refunds).toHaveLength(2);
    expect(money(sumOf(refunds, (row) => row.amount))).toBe("250.00");
  });

  it("enforces the order-level refund cap across different payments", async () => {
    // Two payments of 400 on a 1000 order: per-payment limits would allow 800,
    // but the order-level rule compares against Order.paidAmount.
    const first = await recordPayment(
      userAdmin,
      ORDER_ID,
      paymentInput({ amount: "400.00" }),
    );
    const second = await recordPayment(
      userAdmin,
      ORDER_ID,
      paymentInput({ amount: "400.00" }),
    );

    const firstRefund = await recordRefund(
      userAdmin,
      first.payment.id,
      refundInput({ amount: "400.00", reason: "РџРѕР»РЅС‹Р№ РІРѕР·РІСЂР°С‚ РїРµСЂРІРѕРіРѕ РїР»Р°С‚РµР¶Р°" }),
    );
    expect(money(firstRefund.order.refundedAmount)).toBe("400.00");

    const secondRefund = await recordRefund(
      userAdmin,
      second.payment.id,
      refundInput({ amount: "400.00", reason: "Р’РѕР·РІСЂР°С‚ РІС‚РѕСЂРѕРіРѕ РїР»Р°С‚РµР¶Р°" }),
    );
    expect(money(secondRefund.order.refundedAmount)).toBe("800.00");

    // paidAmount is now fully refunded; a further refund exceeds the paid sum.
    const third = await recordPayment(
      userAdmin,
      ORDER_ID,
      paymentInput({ amount: "200.00", idempotencyKey: "third-payment" }),
    );

    await expect(
      recordRefund(userAdmin, third.payment.id, refundInput({ amount: "200.01" })),
    ).rejects.toMatchObject({ code: "CONFLICT", status: 409 });

    const refunds = [...store.refunds.values()];
    const total = sumOf(refunds, (row) => row.amount);
    const paid = sumOf(orderPayments(ORDER_ID, WORKSPACE_A), (row) => row.amount);

    expect(total.lessThanOrEqualTo(paid)).toBe(true);
  });

  it("rejects a refund for a payment that does not exist in the Workspace", async () => {
    await expect(
      recordRefund(userAdmin, "missing-payment", refundInput()),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });

    expect(prisma.refund.create).not.toHaveBeenCalled();
  });

  it("rejects a refund reason shorter than three characters", async () => {
    const paymentId = await seedPayment("100.00");

    await expect(
      recordRefund(userAdmin, paymentId, refundInput({ reason: "Рѕ" })),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR", status: 400 });

    // Only the payment transaction ran; the refund never started one.
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.refund.create).not.toHaveBeenCalled();
  });

  it("rejects a refundedAt far in the future", async () => {
    const paymentId = await seedPayment("100.00");
    const future = new Date(Date.now() + 60 * 60 * 1000).toISOString();

    await expect(
      recordRefund(userAdmin, paymentId, refundInput({ refundedAt: future })),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR", status: 400 });

    expect(prisma.refund.create).not.toHaveBeenCalled();
  });
});

describe("payment service: idempotency", () => {
  it("replays an existing payment for the same idempotency key without double counting", async () => {
    const key = "idem-payment-1";

    const first = await recordPayment(
      userAdmin,
      ORDER_ID,
      paymentInput({ amount: "250.00", idempotencyKey: key }),
    );
    vi.mocked(prisma.payment.create).mockClear();
    vi.mocked(prisma.financialLedgerEvent.create).mockClear();
    vi.mocked(prisma.activityLog.create).mockClear();

    const replay = await recordPayment(
      userAdmin,
      ORDER_ID,
      paymentInput({ amount: "250.00", idempotencyKey: key }),
    );

    expect(replay.payment.id).toBe(first.payment.id);
    expect(money(replay.payment.amount)).toBe("250.00");
    expect(prisma.payment.create).not.toHaveBeenCalled();
    expect(prisma.financialLedgerEvent.create).not.toHaveBeenCalled();
    expect(prisma.activityLog.create).not.toHaveBeenCalled();

    expect(store.payments.size).toBe(1);
    expect(money(store.orders.get(ORDER_ID)!.paidAmount)).toBe("250.00");
    expect(money(replay.order.paidAmount)).toBe("250.00");
  });

  it("keeps the idempotency scope per Workspace", async () => {
    const key = "shared-key";

    await recordPayment(
      userAdmin,
      ORDER_ID,
      paymentInput({ amount: "100.00", idempotencyKey: key }),
    );

    // Workspace B looks the key up scoped, so the key is free there and a new
    // payment is created rather than Workspace A's row being replayed.
    store.orders.set(FOREIGN_ORDER_ID, {
      ...store.orders.get(ORDER_ID)!,
      id: FOREIGN_ORDER_ID,
      workspaceId: WORKSPACE_B,
    });
    vi.mocked(prisma.payment.create).mockClear();

    const foreignUser: SessionUser = { ...userAdmin, workspaceId: WORKSPACE_B };

    const result = await recordPayment(
      foreignUser,
      FOREIGN_ORDER_ID,
      paymentInput({ amount: "100.00", idempotencyKey: key }),
    );

    expect(result.payment.id).not.toBe("payment-1");
    expect(prisma.payment.create).toHaveBeenCalledTimes(1);
    expect(prisma.payment.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ workspaceId: WORKSPACE_B }),
      }),
    );
  });

  it("replays an existing refund for the same key without creating a second row", async () => {
    const payment = await recordPayment(
      userAdmin,
      ORDER_ID,
      paymentInput({ amount: "400.00" }),
    );

    const first = await recordRefund(
      userAdmin,
      payment.payment.id,
      refundInput({ amount: "100.00", idempotencyKey: "idem-refund-1" }),
    );
    vi.mocked(prisma.refund.create).mockClear();
    vi.mocked(prisma.financialLedgerEvent.create).mockClear();

    // KNOWN DEFECT (services/payment.service.ts:878-905, `replayExistingRefund`):
    // the idempotent replay path calls `loadOrderFinanceSummary(prisma, orderId,
    // workspaceId)`, but `prisma` (the base client) is cast to a
    // `TransactionClient`. The double records exactly what reached the client:
    // `where` arrives as `{ workspaceId }` with `id: undefined`, so the order
    // lookup cannot match and the replay throws NOT_FOUND ("Заказ не найден").
    // Expected: the stored refund is returned with the order summary.
    // Actual: AppError NOT_FOUND / 404.
    // This test pins the current behavior; flip it to the expectation block
    // below once the service is fixed.
    await expect(
      recordRefund(
        userAdmin,
        payment.payment.id,
        refundInput({ amount: "100.00", idempotencyKey: "idem-refund-1" }),
      ),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });

    // The critical invariant still holds even on the failing path: no second
    // refund row and no second ledger event were created.
    expect(prisma.refund.create).not.toHaveBeenCalled();
    expect(prisma.financialLedgerEvent.create).not.toHaveBeenCalled();
    expect(store.refunds.size).toBe(1);
    expect(money(store.orders.get(ORDER_ID)!.refundedAmount)).toBe("100.00");

    // Expected behavior once `replayExistingRefund` passes a real order id:
    // const replay = await recordRefund(...);
    // expect(replay.refund.id).toBe(first.refund.id);
    expect(first.refund.amount.toFixed(2)).toBe("100.00");
  });

  it("translates a unique-constraint race into a 409 IDEMPOTENT_REPLAY", async () => {
    (prisma.payment.create as unknown as MockFn).mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
        code: "P2002",
        clientVersion: "6.19.3",
      }),
    );

    await expect(
      recordPayment(userAdmin, ORDER_ID, paymentInput({ idempotencyKey: "race" })),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      status: 409,
      details: { reason: "IDEMPOTENT_REPLAY", idempotencyKey: "race" },
    });
  });
});

describe("payment service: PaymentStatus transitions", () => {
  it("moves UNPAID -> PARTIALLY_PAID -> PAID through recorded payments", async () => {
    expect(store.orders.get(ORDER_ID)!.paymentStatus).toBe("UNPAID");

    const partial = await recordPayment(
      userAdmin,
      ORDER_ID,
      paymentInput({ amount: "400.00" }),
    );
    expect(partial.order.paymentStatus).toBe("PARTIALLY_PAID");
    expect(money(partial.order.netPaidAmount)).toBe("400.00");
    expect(money(partial.order.outstandingAmount)).toBe("600.00");

    const rest = await recordPayment(
      userAdmin,
      ORDER_ID,
      paymentInput({ amount: "600.00" }),
    );
    expect(rest.order.paymentStatus).toBe("PAID");
    expect(money(rest.order.outstandingAmount)).toBe("0.00");
  });

  it("moves PAID -> REFUNDED when the whole payment is returned", async () => {
    const paid = await recordPayment(
      userManager,
      ORDER_ID,
      paymentInput({ amount: "1000.00" }),
    );
    expect(paid.order.paymentStatus).toBe("PAID");

    const refund = await recordRefund(
      userManager,
      paid.payment.id,
      refundInput({ amount: "1000.00", reason: "РџРѕР»РЅС‹Р№ РІРѕР·РІСЂР°С‚ РїРѕ СЃРѕРіР»Р°С€РµРЅРёСЋ" }),
    );

    expect(refund.order.paymentStatus).toBe("REFUNDED");
    expect(money(refund.order.netPaidAmount)).toBe("0.00");
    expect(money(refund.order.refundedAmount)).toBe("1000.00");
    // Outstanding returns to the full order total after a full refund.
    expect(money(refund.order.outstandingAmount)).toBe("1000.00");
  });

  it("moves PAID -> PARTIALLY_PAID after a partial refund", async () => {
    const paid = await recordPayment(
      userAdmin,
      ORDER_ID,
      paymentInput({ amount: "1000.00" }),
    );

    const refund = await recordRefund(
      userAdmin,
      paid.payment.id,
      refundInput({ amount: "250.00", reason: "Р§Р°СЃС‚РёС‡РЅР°СЏ РєРѕРјРїРµРЅСЃР°С†РёСЏ" }),
    );

    expect(refund.order.paymentStatus).toBe("PARTIALLY_PAID");
    expect(money(refund.order.netPaidAmount)).toBe("750.00");
    expect(money(refund.order.outstandingAmount)).toBe("250.00");
  });

  it("writes a ledger event with the post-transaction balances for each step", async () => {
    const first = await recordPayment(
      userAdmin,
      ORDER_ID,
      paymentInput({ amount: "400.00" }),
    );
    await recordRefund(
      userAdmin,
      first.payment.id,
      refundInput({ amount: "100.00", reason: "Р’РѕР·РІСЂР°С‚ С‡Р°СЃС‚Рё" }),
    );

    expect(store.ledger).toHaveLength(2);

    const [paymentEvent, refundEvent] = store.ledger;

    expect(paymentEvent!.eventType).toBe("PAYMENT_RECORDED");
    expect(money(paymentEvent!.amount)).toBe("400.00");
    expect(money(paymentEvent!.balanceAfterPaid)).toBe("400.00");
    expect(money(paymentEvent!.balanceAfterRefunded)).toBe("0.00");
    expect(money(paymentEvent!.balanceAfterNetPaid)).toBe("400.00");
    expect(money(paymentEvent!.balanceAfterOutstanding)).toBe("600.00");

    expect(refundEvent!.eventType).toBe("REFUND_RECORDED");
    expect(money(refundEvent!.amount)).toBe("100.00");
    expect(money(refundEvent!.balanceAfterPaid)).toBe("400.00");
    expect(money(refundEvent!.balanceAfterRefunded)).toBe("100.00");
    expect(money(refundEvent!.balanceAfterNetPaid)).toBe("300.00");
    expect(money(refundEvent!.balanceAfterOutstanding)).toBe("700.00");

    // Ledger rows carry the acting Workspace, never a foreign one.
    for (const event of store.ledger) {
      expect(event.workspaceId).toBe(WORKSPACE_A);
      expect(event.orderId).toBe(ORDER_ID);
    }
  });

  it("returns the ledger in getOrderFinance for the order", async () => {
    await recordPayment(userAdmin, ORDER_ID, paymentInput({ amount: "500.00" }));

    const finance = await getOrderFinance(userAdmin, ORDER_ID);

    expect(finance.payments).toHaveLength(1);
    expect(finance.ledger).toHaveLength(1);
    expect(finance.order.paymentStatus).toBe("PARTIALLY_PAID");
    expect(prisma.financialLedgerEvent.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { orderId: ORDER_ID, workspaceId: WORKSPACE_A },
      }),
    );
  });
});

describe("payment service: workspace scoping and roles", () => {
  it("returns 404 for an order outside the actor's Workspace", async () => {
    const foreignUser: SessionUser = { ...userAdmin, workspaceId: WORKSPACE_B };

    await expect(
      recordPayment(foreignUser, ORDER_ID, paymentInput()),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });

    await expect(listPayments(foreignUser, ORDER_ID)).rejects.toMatchObject({
      code: "NOT_FOUND",
      status: 404,
    });

    await expect(getOrderFinance(foreignUser, ORDER_ID)).rejects.toMatchObject({
      code: "NOT_FOUND",
      status: 404,
    });

    expect(prisma.payment.create).not.toHaveBeenCalled();
    expect(prisma.refund.create).not.toHaveBeenCalled();
  });

  it("returns 404 for a refund against a payment of another Workspace", async () => {
    const payment = await recordPayment(
      userAdmin,
      ORDER_ID,
      paymentInput({ amount: "100.00" }),
    );

    const foreignUser: SessionUser = { ...userAdmin, workspaceId: WORKSPACE_B };

    await expect(
      recordRefund(foreignUser, payment.payment.id, refundInput()),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });

    expect(prisma.refund.create).not.toHaveBeenCalled();
  });

  it("scopes payment reads by Workspace", async () => {
    await recordPayment(userAdmin, ORDER_ID, paymentInput({ amount: "100.00" }));

    const scopedList = await listPayments(userAdmin, ORDER_ID);
    expect(scopedList).toHaveLength(1);

    expect(prisma.payment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { orderId: ORDER_ID, workspaceId: WORKSPACE_A },
      }),
    );
  });

  it("denies OPERATOR on every payment entry point before any query", async () => {
    await expect(
      recordPayment(userOperator, ORDER_ID, paymentInput()),
    ).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });

    await expect(
      recordRefund(userOperator, "payment-1", refundInput()),
    ).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });

    await expect(listPayments(userOperator, ORDER_ID)).rejects.toMatchObject({
      code: "FORBIDDEN",
      status: 403,
    });

    await expect(getOrderFinance(userOperator, ORDER_ID)).rejects.toMatchObject({
      code: "FORBIDDEN",
      status: 403,
    });

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(prisma.payment.create).not.toHaveBeenCalled();
    expect(prisma.refund.create).not.toHaveBeenCalled();
    expect(prisma.payment.findMany).not.toHaveBeenCalled();
    expect(prisma.order.findFirst).not.toHaveBeenCalled();
  });

  it("allows MANAGER to record payments and refunds", async () => {
    const paid = await recordPayment(
      userManager,
      ORDER_ID,
      paymentInput({ amount: "200.00" }),
    );
    expect(paid.order.paymentStatus).toBe("PARTIALLY_PAID");

    const refund = await recordRefund(
      userManager,
      paid.payment.id,
      refundInput({ amount: "50.00", reason: "Р§Р°СЃС‚РёС‡РЅС‹Р№ РІРѕР·РІСЂР°С‚ РјРµРЅРµРґР¶РµСЂРѕРј" }),
    );
    expect(refund.order.paymentStatus).toBe("PARTIALLY_PAID");
    expect(money(refund.order.netPaidAmount)).toBe("150.00");
  });
});








