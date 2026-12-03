import "server-only";
import {
  Prisma,
  type Currency,
  type FinancialEventType,
  type PaymentMethod,
  type PaymentStatus,
} from "@prisma/client";
import { prisma } from "@/lib/database/prisma";
import { AppError } from "@/lib/errors";
import { requireRole, type SessionUser } from "@/lib/auth/session";
import {
  canRecordPayment,
  canRecordRefund,
  canViewFinanceAnalytics,
  PAYMENT_RECORD_ROLES,
} from "@/lib/auth/roles";
import { calculateOrderBalance } from "@/lib/utils/money";
import {
  financeSummaryQuerySchema,
  paymentCreateSchema,
  refundCreateSchema,
  type FinanceSummaryQuery,
  type PaymentCreateInput,
  type RefundCreateInput,
} from "@/lib/validation/payments";
import { randomUUID } from "node:crypto";

const ZERO = new Prisma.Decimal(0);

export type PaymentActor = {
  id: string;
  name: string;
  email: string;
};

export type PaymentRefundRow = {
  id: string;
  amount: Prisma.Decimal;
  currency: Currency;
  refundedAt: Date;
  reason: string;
  comment: string | null;
  paymentId: string | null;
  createdAt: Date;
};

export type PaymentRow = {
  id: string;
  orderId: string;
  amount: Prisma.Decimal;
  currency: Currency;
  paidAt: Date;
  method: PaymentMethod;
  comment: string | null;
  idempotencyKey: string;
  createdAt: Date;
  recordedByName: string | null;
  refundedAmount: Prisma.Decimal;
  refunds: PaymentRefundRow[];
};

export type OrderFinanceSummary = {
  id: string;
  number: string;
  currency: Currency;
  totalAmount: Prisma.Decimal;
  paidAmount: Prisma.Decimal;
  refundedAmount: Prisma.Decimal;
  netPaidAmount: Prisma.Decimal;
  outstandingAmount: Prisma.Decimal;
  paymentStatus: PaymentStatus;
};

export type FinancialLedgerRow = {
  id: string;
  orderId: string;
  paymentId: string | null;
  refundId: string | null;
  eventType: FinancialEventType;
  amount: Prisma.Decimal;
  currency: Currency;
  occurredAt: Date;
  balanceAfterPaid: Prisma.Decimal;
  balanceAfterRefunded: Prisma.Decimal;
  balanceAfterNetPaid: Prisma.Decimal;
  balanceAfterOutstanding: Prisma.Decimal;
  actorName: string | null;
  createdAt: Date;
};

export type PaymentRecordResult = {
  payment: PaymentRow;
  order: OrderFinanceSummary;
};

export type RefundRecordResult = {
  refund: PaymentRefundRow;
  order: OrderFinanceSummary;
};

export type OrderFinanceResult = {
  order: OrderFinanceSummary;
  payments: PaymentRow[];
  refunds: PaymentRefundRow[];
  ledger: FinancialLedgerRow[];
};

export type FinanceStatusCount = {
  status: PaymentStatus;
  count: number;
  totalAmount: Prisma.Decimal;
  outstandingAmount: Prisma.Decimal;
};

export type FinanceCurrencyBreakdown = {
  currency: Currency;
  orders: number;
  totalAmount: Prisma.Decimal;
  paidAmount: Prisma.Decimal;
  refundedAmount: Prisma.Decimal;
  netPaidAmount: Prisma.Decimal;
  outstandingAmount: Prisma.Decimal;
};

export type FinanceSummary = {
  totals: {
    orders: number;
    totalAmount: Prisma.Decimal;
    paidAmount: Prisma.Decimal;
    refundedAmount: Prisma.Decimal;
    netPaidAmount: Prisma.Decimal;
    outstandingAmount: Prisma.Decimal;
  };
  statusCounts: FinanceStatusCount[];
  byCurrency: FinanceCurrencyBreakdown[];
};

const paymentActorSelect = {
  id: true,
  name: true,
  email: true,
} satisfies Prisma.UserSelect;

/**
 * Money is serialized as a fixed two-decimal string so JSON consumers never see
 * a floating-point rounding artifact.
 */
function moneyToString(value: Prisma.Decimal): string {
  return value.toFixed(2);
}

function toOrderFinanceSummary(order: {
  id: string;
  number: string;
  currency: Currency;
  totalAmount: Prisma.Decimal;
  paidAmount: Prisma.Decimal;
  refundedAmount: Prisma.Decimal;
  netPaidAmount: Prisma.Decimal;
  outstandingAmount: Prisma.Decimal;
  paymentStatus: PaymentStatus;
}): OrderFinanceSummary {
  return {
    id: order.id,
    number: order.number,
    currency: order.currency,
    totalAmount: order.totalAmount,
    paidAmount: order.paidAmount,
    refundedAmount: order.refundedAmount,
    netPaidAmount: order.netPaidAmount,
    outstandingAmount: order.outstandingAmount,
    paymentStatus: order.paymentStatus,
  };
}

function isUniqueConstraintError(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002"
  );
}

function assertCanRecordPayment(user: SessionUser): void {
  if (!canRecordPayment(user.role)) {
    throw new AppError("FORBIDDEN", "РќРµРґРѕСЃС‚Р°С‚РѕС‡РЅРѕ РїСЂР°РІ РґР»СЏ С„РёРєСЃР°С†РёРё РїР»Р°С‚РµР¶Р°");
  }
}

function assertCanRecordRefund(user: SessionUser): void {
  if (!canRecordRefund(user.role)) {
    throw new AppError("FORBIDDEN", "РќРµРґРѕСЃС‚Р°С‚РѕС‡РЅРѕ РїСЂР°РІ РґР»СЏ РѕС„РѕСЂРјР»РµРЅРёСЏ РІРѕР·РІСЂР°С‚Р°");
  }
}

function assertCanViewFinance(user: SessionUser): void {
  if (!canViewFinanceAnalytics(user.role)) {
    throw new AppError("FORBIDDEN", "РќРµРґРѕСЃС‚Р°С‚РѕС‡РЅРѕ РїСЂР°РІ РґР»СЏ РїСЂРѕСЃРјРѕС‚СЂР° С„РёРЅР°РЅСЃРѕРІ");
  }
}

/**
 * Structural view of the Prisma client that both the base `PrismaClient` and a
 * `PrismaClient` transaction client satisfy, so callers never need a cast.
 */
type OrderSummaryReader = {
  order: {
    findFirst(args: {
      where: { id: string; workspaceId: string };
      select: OrderFinanceSummarySelect;
    }): Promise<OrderFinanceSummaryRow | null>;
  };
};

type OrderFinanceSummarySelect = {
  id: true;
  number: true;
  currency: true;
  totalAmount: true;
  paidAmount: true;
  refundedAmount: true;
  netPaidAmount: true;
  outstandingAmount: true;
  paymentStatus: true;
};

type OrderFinanceSummaryRow = {
  id: string;
  number: string;
  currency: Currency;
  totalAmount: Prisma.Decimal;
  paidAmount: Prisma.Decimal;
  refundedAmount: Prisma.Decimal;
  netPaidAmount: Prisma.Decimal;
  outstandingAmount: Prisma.Decimal;
  paymentStatus: PaymentStatus;
};

async function loadOrderFinanceSummary(
  db: OrderSummaryReader,
  orderId: string,
  workspaceId: string,
): Promise<OrderFinanceSummary> {
  const order = await db.order.findFirst({
    where: { id: orderId, workspaceId },
    select: {
      id: true,
      number: true,
      currency: true,
      totalAmount: true,
      paidAmount: true,
      refundedAmount: true,
      netPaidAmount: true,
      outstandingAmount: true,
      paymentStatus: true,
    },
  });

  if (!order) {
    throw new AppError("NOT_FOUND", "Р—Р°РєР°Р· РЅРµ РЅР°Р№РґРµРЅ");
  }

  return toOrderFinanceSummary(order);
}

type PaymentRowWithRelations = {
  id: string;
  orderId: string;
  amount: Prisma.Decimal;
  currency: Currency;
  paidAt: Date;
  method: PaymentMethod;
  comment: string | null;
  idempotencyKey: string;
  createdAt: Date;
  recordedBy: { id: string; name: string; email: string } | null;
  refunds: Array<{
    id: string;
    amount: Prisma.Decimal;
    currency: Currency;
    refundedAt: Date;
    reason: string;
    comment: string | null;
    createdAt: Date;
  }>;
};

function toPaymentRow(row: PaymentRowWithRelations): PaymentRow {
  const refundedAmount = row.refunds.reduce(
    (sum, refund) => sum.plus(refund.amount),
    ZERO,
  );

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
    recordedByName: row.recordedBy?.name ?? null,
    // Payment rows expose only their own refunds; the balance of the order is
    // reported on the order summary, not per payment.
    refundedAmount,
    refunds: row.refunds.map((refund) => ({
      id: refund.id,
      amount: refund.amount,
      currency: refund.currency,
      refundedAt: refund.refundedAt,
      reason: refund.reason,
      comment: refund.comment,
      paymentId: row.id,
      createdAt: refund.createdAt,
    })),
  };
}

const paymentRowSelect = {
  id: true,
  orderId: true,
  amount: true,
  currency: true,
  paidAt: true,
  method: true,
  comment: true,
  idempotencyKey: true,
  createdAt: true,
  recordedBy: { select: paymentActorSelect },
  refunds: {
    select: {
      id: true,
      amount: true,
      currency: true,
      refundedAt: true,
      reason: true,
      comment: true,
      createdAt: true,
    },
    orderBy: { refundedAt: "asc" },
  },
} satisfies Prisma.PaymentSelect;

type PaymentWithSelect = Prisma.PaymentGetPayload<{ select: typeof paymentRowSelect }>;

function toPaymentRowFromSelect(row: PaymentWithSelect): PaymentRow {
  return toPaymentRow(row);
}

/**
 * Records a payment against an order. The order row is locked for update so
 * concurrent payments on the same order serialize and cannot both pass the
 * overpayment check against a stale balance.
 */
export async function recordPayment(
  user: SessionUser,
  orderId: string,
  input: PaymentCreateInput,
): Promise<PaymentRecordResult> {
  assertCanRecordPayment(user);

  if (!orderId) {
    throw new AppError("VALIDATION_ERROR", "Не указан ID заказа");
  }

  // Defence in depth: internal callers may pass raw input, while the Route
  // Handler already passes the transformed contract (`amount` — Decimal,
  // `paidAt` — Date). `paymentCreateSchema` accepts both shapes, so re-running
  // it here validates raw input without rejecting an already-normalized value.
  const parsed = paymentCreateSchema.safeParse(input);

  if (!parsed.success) {
    throw new AppError("VALIDATION_ERROR", "Некорректные данные платежа", {
      details: parsed.error.issues,
    });
  }

  const { amount, currency, paidAt, method, comment, idempotencyKey } = parsed.data;
  const idempotencyKeyValue = idempotencyKey ?? randomUUID();

  const existingPayment = await prisma.payment.findFirst({
    where: { workspaceId: user.workspaceId, idempotencyKey: idempotencyKeyValue },
    select: { id: true, orderId: true },
  });

  if (existingPayment) {
    return replayExistingPayment(user, existingPayment.id, existingPayment.orderId);
  }

  return prisma.$transaction(async (tx) => {
    const orderLock = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id"
      FROM "Order"
      WHERE "id" = ${orderId}
        AND "workspaceId" = ${user.workspaceId}
      FOR UPDATE
    `;

    if (orderLock.length === 0) {
      throw new AppError("NOT_FOUND", "Р—Р°РєР°Р· РЅРµ РЅР°Р№РґРµРЅ");
    }

    const order = await tx.order.findFirst({
      where: { id: orderId, workspaceId: user.workspaceId },
      select: {
        id: true,
        number: true,
        currency: true,
        totalAmount: true,
        paidAmount: true,
        refundedAmount: true,
        netPaidAmount: true,
        outstandingAmount: true,
        paymentStatus: true,
      },
    });

    if (!order) {
      throw new AppError("NOT_FOUND", "Р—Р°РєР°Р· РЅРµ РЅР°Р№РґРµРЅ");
    }

    const requestedCurrency = currency ?? order.currency;

    if (requestedCurrency !== order.currency) {
      throw new AppError(
        "VALIDATION_ERROR",
        "Р’Р°Р»СЋС‚Р° РїР»Р°С‚РµР¶Р° РґРѕР»Р¶РЅР° СЃРѕРІРїР°РґР°С‚СЊ СЃ РІР°Р»СЋС‚РѕР№ Р·Р°РєР°Р·Р°",
      );
    }

    // Recompute from the rows themselves: the cached order columns are the
    // aggregate we write, but they must not be trusted as the source of truth
    // when validating a new payment.
    const [paymentSum, refundSum] = await Promise.all([
      tx.payment.aggregate({
        where: { orderId: order.id, workspaceId: user.workspaceId },
        _sum: { amount: true },
      }),
      tx.refund.aggregate({
        where: { orderId: order.id, workspaceId: user.workspaceId },
        _sum: { amount: true },
      }),
    ]);

    const paidTotal = paymentSum._sum.amount ?? ZERO;
    const refundedTotal = refundSum._sum.amount ?? ZERO;
    const nextPaidTotal = paidTotal.plus(amount);

    if (nextPaidTotal.greaterThan(order.totalAmount)) {
      throw new AppError(
        "CONFLICT",
        "РЎСѓРјРјР° РїР»Р°С‚РµР¶РµР№ РїСЂРµРІС‹С€Р°РµС‚ СЃС‚РѕРёРјРѕСЃС‚СЊ Р·Р°РєР°Р·Р°",
        {
          details: {
            reason: "OVERPAYMENT",
            totalAmount: moneyToString(order.totalAmount),
            paidAmount: moneyToString(paidTotal),
            requestedAmount: moneyToString(amount),
            availableAmount: moneyToString(
              Prisma.Decimal.max(ZERO, order.totalAmount.minus(paidTotal)),
            ),
          },
        },
      );
    }

    const balance = calculateOrderBalance({
      totalAmount: order.totalAmount,
      paidAmount: nextPaidTotal,
      refundedAmount: refundedTotal,
    });

    let created: Prisma.PaymentGetPayload<{ select: typeof paymentRowSelect }>;

    try {
      created = await tx.payment.create({
        data: {
          workspaceId: user.workspaceId,
          orderId: order.id,
          amount,
          currency: order.currency,
          paidAt,
          method,
          comment: comment ?? null,
          idempotencyKey: idempotencyKeyValue,
          recordedById: user.id,
        },
        select: paymentRowSelect,
      });
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        // A concurrent request won the idempotency race. The transaction is
        // aborted, so the caller re-reads the stored payment outside of it.
        throw new AppError("CONFLICT", "РџР»Р°С‚С‘Р¶ СЃ С‚Р°РєРёРј РєР»СЋС‡РѕРј СѓР¶Рµ СЃСѓС‰РµСЃС‚РІСѓРµС‚", {
          details: { reason: "IDEMPOTENT_REPLAY", idempotencyKey: idempotencyKeyValue },
        });
      }

      throw error;
    }

    const updatedOrder = await tx.order.update({
      where: { id: order.id },
      data: {
        paidAmount: nextPaidTotal,
        refundedAmount: refundedTotal,
        netPaidAmount: balance.netPaidAmount,
        outstandingAmount: balance.outstandingAmount,
        paymentStatus: balance.paymentStatus,
        updatedById: user.id,
      },
      select: {
        id: true,
        number: true,
        currency: true,
        totalAmount: true,
        paidAmount: true,
        refundedAmount: true,
        netPaidAmount: true,
        outstandingAmount: true,
        paymentStatus: true,
      },
    });

    await tx.financialLedgerEvent.create({
      data: {
        workspaceId: user.workspaceId,
        orderId: order.id,
        paymentId: created.id,
        refundId: null,
        eventType: "PAYMENT_RECORDED",
        amount,
        currency: order.currency,
        occurredAt: paidAt,
        balanceAfterPaid: nextPaidTotal,
        balanceAfterRefunded: refundedTotal,
        balanceAfterNetPaid: balance.netPaidAmount,
        balanceAfterOutstanding: balance.outstandingAmount,
        actorId: user.id,
        metadata: {
          method,
          paymentId: created.id,
        },
      },
    });

    await tx.activityLog.create({
      data: {
        workspaceId: user.workspaceId,
        entityType: "order",
        entityId: order.id,
        action: "order.payment_recorded",
        actorId: user.id,
        metadata: {
          paymentId: created.id,
          amount: moneyToString(amount),
          currency: order.currency,
          method,
          paidAt: paidAt.toISOString(),
          paymentStatus: balance.paymentStatus,
          outstandingAmount: moneyToString(balance.outstandingAmount),
        },
      },
    });

    return {
      payment: toPaymentRowFromSelect(created),
      order: toOrderFinanceSummary(updatedOrder),
    };
  });
}

/**
 * Returns the already stored payment for a repeated idempotency key together
 * with the current order finance summary, without creating a second row.
 */
async function replayExistingPayment(
  user: SessionUser,
  paymentId: string,
  orderId: string,
): Promise<PaymentRecordResult> {
  const payment = await prisma.payment.findFirst({
    where: { id: paymentId, workspaceId: user.workspaceId },
    select: paymentRowSelect,
  });

  if (!payment) {
    throw new AppError("NOT_FOUND", "Р—Р°РєР°Р· РЅРµ РЅР°Р№РґРµРЅ");
  }

  const order = await loadOrderFinanceSummary(prisma, orderId, user.workspaceId);

  return { payment: toPaymentRowFromSelect(payment), order };
}

export async function listPayments(
  user: SessionUser,
  orderId: string,
): Promise<PaymentRow[]> {
  requireRole(user, PAYMENT_RECORD_ROLES);

  if (!orderId) {
    throw new AppError("VALIDATION_ERROR", "РќРµ СѓРєР°Р·Р°РЅ ID Р·Р°РєР°Р·Р°");
  }

  const order = await prisma.order.findFirst({
    where: { id: orderId, workspaceId: user.workspaceId },
    select: { id: true },
  });

  if (!order) {
    throw new AppError("NOT_FOUND", "Р—Р°РєР°Р· РЅРµ РЅР°Р№РґРµРЅ");
  }

  const payments = await prisma.payment.findMany({
    where: { orderId: order.id, workspaceId: user.workspaceId },
    select: paymentRowSelect,
    orderBy: [{ paidAt: "desc" }, { createdAt: "desc" }],
  });

  return payments.map(toPaymentRowFromSelect);
}

/**
 * Records a refund against a specific payment. The payment row is locked first
 * so per-payment refund limits cannot be exceeded by concurrent requests, then
 * its order is locked to update the aggregate balances consistently.
 */
export async function recordRefund(
  user: SessionUser,
  paymentId: string,
  input: RefundCreateInput,
): Promise<RefundRecordResult> {
  assertCanRecordRefund(user);

  if (!paymentId) {
    throw new AppError("VALIDATION_ERROR", "Не указан ID платежа");
  }

  // Same defence-in-depth rule as `recordPayment`: the schema accepts both the
  // raw JSON shape and the already-transformed contract.
  const parsed = refundCreateSchema.safeParse(input);

  if (!parsed.success) {
    throw new AppError("VALIDATION_ERROR", "Некорректные данные возврата", {
      details: parsed.error.issues,
    });
  }

  const { amount, reason, comment, refundedAt, idempotencyKey } = parsed.data;
  const idempotencyKeyValue = idempotencyKey ?? randomUUID();

  const existingRefund = await prisma.refund.findFirst({
    where: { workspaceId: user.workspaceId, idempotencyKey: idempotencyKeyValue },
    select: { id: true, orderId: true, paymentId: true },
  });

  if (existingRefund) {
    return replayExistingRefund(user, existingRefund.id);
  }

  return prisma.$transaction(async (tx) => {
    const paymentLock = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id"
      FROM "Payment"
      WHERE "id" = ${paymentId}
        AND "workspaceId" = ${user.workspaceId}
      FOR UPDATE
    `;

    if (paymentLock.length === 0) {
      throw new AppError("NOT_FOUND", "РџР»Р°С‚С‘Р¶ РЅРµ РЅР°Р№РґРµРЅ");
    }

    const payment = await tx.payment.findFirst({
      where: { id: paymentId, workspaceId: user.workspaceId },
      select: {
        id: true,
        orderId: true,
        amount: true,
        currency: true,
      },
    });

    if (!payment) {
      throw new AppError("NOT_FOUND", "РџР»Р°С‚С‘Р¶ РЅРµ РЅР°Р№РґРµРЅ");
    }

    const orderLock = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id"
      FROM "Order"
      WHERE "id" = ${payment.orderId}
        AND "workspaceId" = ${user.workspaceId}
      FOR UPDATE
    `;

    if (orderLock.length === 0) {
      throw new AppError("NOT_FOUND", "РџР»Р°С‚С‘Р¶ РЅРµ РЅР°Р№РґРµРЅ");
    }

    const order = await tx.order.findFirst({
      where: { id: payment.orderId, workspaceId: user.workspaceId },
      select: {
        id: true,
        number: true,
        currency: true,
        totalAmount: true,
        paidAmount: true,
        refundedAmount: true,
        netPaidAmount: true,
        outstandingAmount: true,
        paymentStatus: true,
      },
    });

    if (!order) {
      throw new AppError("NOT_FOUND", "РџР»Р°С‚С‘Р¶ РЅРµ РЅР°Р№РґРµРЅ");
    }

    const [paymentRefundSum, orderRefundSum] = await Promise.all([
      tx.refund.aggregate({
        where: {
          paymentId: payment.id,
          orderId: order.id,
          workspaceId: user.workspaceId,
        },
        _sum: { amount: true },
      }),
      tx.refund.aggregate({
        where: { orderId: order.id, workspaceId: user.workspaceId },
        _sum: { amount: true },
      }),
    ]);

    const paymentRefundedTotal = paymentRefundSum._sum.amount ?? ZERO;
    const orderRefundedTotal = orderRefundSum._sum.amount ?? ZERO;

    const refundableOnPayment = Prisma.Decimal.max(
      ZERO,
      payment.amount.minus(paymentRefundedTotal),
    );

    if (amount.greaterThan(refundableOnPayment)) {
      throw new AppError(
        "CONFLICT",
        "РЎСѓРјРјР° РІРѕР·РІСЂР°С‚Р° РїСЂРµРІС‹С€Р°РµС‚ СЃСѓРјРјСѓ РїР»Р°С‚РµР¶Р°",
        {
          details: {
            reason: "REFUND_EXCEEDS_PAYMENT",
            paymentAmount: moneyToString(payment.amount),
            alreadyRefunded: moneyToString(paymentRefundedTotal),
            requestedAmount: moneyToString(amount),
            availableAmount: moneyToString(refundableOnPayment),
          },
        },
      );
    }

    // Refunds cannot exceed what was actually paid for the order: the payment
    // limit alone does not protect against refunding a payment that was never
    // netted against the order total.
    if (orderRefundedTotal.plus(amount).greaterThan(order.paidAmount)) {
      throw new AppError(
        "CONFLICT",
        "РЎСѓРјРјР° РІРѕР·РІСЂР°С‚РѕРІ РїСЂРµРІС‹С€Р°РµС‚ РѕРїР»Р°С‡РµРЅРЅСѓСЋ СЃСѓРјРјСѓ Р·Р°РєР°Р·Р°",
        {
          details: {
            reason: "REFUND_EXCEEDS_PAYMENT",
            paidAmount: moneyToString(order.paidAmount),
            alreadyRefunded: moneyToString(orderRefundedTotal),
            requestedAmount: moneyToString(amount),
            availableAmount: moneyToString(
              Prisma.Decimal.max(ZERO, order.paidAmount.minus(orderRefundedTotal)),
            ),
          },
        },
      );
    }

    const nextRefundedTotal = orderRefundedTotal.plus(amount);

    const balance = calculateOrderBalance({
      totalAmount: order.totalAmount,
      paidAmount: order.paidAmount,
      refundedAmount: nextRefundedTotal,
    });

    let created: {
      id: string;
      amount: Prisma.Decimal;
      currency: Currency;
      refundedAt: Date;
      reason: string;
      comment: string | null;
      paymentId: string | null;
      createdAt: Date;
    };

    try {
      created = await tx.refund.create({
        data: {
          workspaceId: user.workspaceId,
          orderId: order.id,
          paymentId: payment.id,
          amount,
          currency: payment.currency,
          refundedAt,
          reason,
          comment: comment ?? null,
          idempotencyKey: idempotencyKeyValue,
          recordedById: user.id,
        },
        select: {
          id: true,
          amount: true,
          currency: true,
          refundedAt: true,
          reason: true,
          comment: true,
          paymentId: true,
          createdAt: true,
        },
      });
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new AppError("CONFLICT", "Р’РѕР·РІСЂР°С‚ СЃ С‚Р°РєРёРј РєР»СЋС‡РѕРј СѓР¶Рµ СЃСѓС‰РµСЃС‚РІСѓРµС‚", {
          details: { reason: "IDEMPOTENT_REPLAY", idempotencyKey: idempotencyKeyValue },
        });
      }

      throw error;
    }

    const updatedOrder = await tx.order.update({
      where: { id: order.id },
      data: {
        refundedAmount: nextRefundedTotal,
        netPaidAmount: balance.netPaidAmount,
        outstandingAmount: balance.outstandingAmount,
        paymentStatus: balance.paymentStatus,
        updatedById: user.id,
      },
      select: {
        id: true,
        number: true,
        currency: true,
        totalAmount: true,
        paidAmount: true,
        refundedAmount: true,
        netPaidAmount: true,
        outstandingAmount: true,
        paymentStatus: true,
      },
    });

    await tx.financialLedgerEvent.create({
      data: {
        workspaceId: user.workspaceId,
        orderId: order.id,
        paymentId: payment.id,
        refundId: created.id,
        eventType: "REFUND_RECORDED",
        amount,
        currency: payment.currency,
        occurredAt: refundedAt,
        balanceAfterPaid: order.paidAmount,
        balanceAfterRefunded: nextRefundedTotal,
        balanceAfterNetPaid: balance.netPaidAmount,
        balanceAfterOutstanding: balance.outstandingAmount,
        actorId: user.id,
        metadata: {
          paymentId: payment.id,
          refundId: created.id,
          reason,
        },
      },
    });

    await tx.activityLog.create({
      data: {
        workspaceId: user.workspaceId,
        entityType: "order",
        entityId: order.id,
        action: "order.refund_recorded",
        actorId: user.id,
        metadata: {
          refundId: created.id,
          paymentId: payment.id,
          amount: moneyToString(amount),
          currency: payment.currency,
          reason,
          refundedAt: refundedAt.toISOString(),
          paymentStatus: balance.paymentStatus,
          outstandingAmount: moneyToString(balance.outstandingAmount),
        },
      },
    });

    return {
      refund: {
        id: created.id,
        amount: created.amount,
        currency: created.currency,
        refundedAt: created.refundedAt,
        reason: created.reason,
        comment: created.comment,
        paymentId: created.paymentId,
        createdAt: created.createdAt,
      },
      order: toOrderFinanceSummary(updatedOrder),
    };
  });
}

/**
 * Idempotent replay of an already recorded refund. The owning order is read from
 * the stored refund row, so the caller does not pass (and cannot spoof) an order
 * id that belongs to a different refund.
 */
async function replayExistingRefund(
  user: SessionUser,
  refundId: string,
): Promise<RefundRecordResult> {
  const refund = await prisma.refund.findFirst({
    where: { id: refundId, workspaceId: user.workspaceId },
    select: {
      id: true,
      orderId: true,
      amount: true,
      currency: true,
      refundedAt: true,
      reason: true,
      comment: true,
      paymentId: true,
      createdAt: true,
    },
  });

  if (!refund) {
    throw new AppError("NOT_FOUND", "РџР»Р°С‚С‘Р¶ РЅРµ РЅР°Р№РґРµРЅ");
  }

  const order = await loadOrderFinanceSummary(prisma, refund.orderId, user.workspaceId);

  return {
    refund: {
      id: refund.id,
      amount: refund.amount,
      currency: refund.currency,
      refundedAt: refund.refundedAt,
      reason: refund.reason,
      comment: refund.comment,
      paymentId: refund.paymentId,
      createdAt: refund.createdAt,
    },
    order,
  };
}

/**
 * Returns the full financial block of a single order: aggregate balances,
 * payments with their refunds and the chronological ledger.
 */
export async function getOrderFinance(
  user: SessionUser,
  orderId: string,
): Promise<OrderFinanceResult> {
  assertCanViewFinance(user);

  if (!orderId) {
    throw new AppError("VALIDATION_ERROR", "РќРµ СѓРєР°Р·Р°РЅ ID Р·Р°РєР°Р·Р°");
  }

  const order = await prisma.order.findFirst({
    where: { id: orderId, workspaceId: user.workspaceId },
    select: {
      id: true,
      number: true,
      currency: true,
      totalAmount: true,
      paidAmount: true,
      refundedAmount: true,
      netPaidAmount: true,
      outstandingAmount: true,
      paymentStatus: true,
    },
  });

  if (!order) {
    throw new AppError("NOT_FOUND", "Р—Р°РєР°Р· РЅРµ РЅР°Р№РґРµРЅ");
  }

  const [payments, refunds, ledger] = await Promise.all([
    prisma.payment.findMany({
      where: { orderId: order.id, workspaceId: user.workspaceId },
      select: paymentRowSelect,
      orderBy: [{ paidAt: "desc" }, { createdAt: "desc" }],
    }),
    prisma.refund.findMany({
      where: { orderId: order.id, workspaceId: user.workspaceId },
      select: {
        id: true,
        amount: true,
        currency: true,
        refundedAt: true,
        reason: true,
        comment: true,
        paymentId: true,
        createdAt: true,
      },
      orderBy: [{ refundedAt: "desc" }, { createdAt: "desc" }],
    }),
    prisma.financialLedgerEvent.findMany({
      where: { orderId: order.id, workspaceId: user.workspaceId },
      select: {
        id: true,
        orderId: true,
        paymentId: true,
        refundId: true,
        eventType: true,
        amount: true,
        currency: true,
        occurredAt: true,
        balanceAfterPaid: true,
        balanceAfterRefunded: true,
        balanceAfterNetPaid: true,
        balanceAfterOutstanding: true,
        createdAt: true,
        actor: { select: paymentActorSelect },
      },
      orderBy: [{ occurredAt: "asc" }, { createdAt: "asc" }],
    }),
  ]);

  return {
    order: toOrderFinanceSummary(order),
    payments: payments.map(toPaymentRowFromSelect),
    refunds,
    ledger: ledger.map((event) => ({
      id: event.id,
      orderId: event.orderId,
      paymentId: event.paymentId,
      refundId: event.refundId,
      eventType: event.eventType,
      amount: event.amount,
      currency: event.currency,
      occurredAt: event.occurredAt,
      balanceAfterPaid: event.balanceAfterPaid,
      balanceAfterRefunded: event.balanceAfterRefunded,
      balanceAfterNetPaid: event.balanceAfterNetPaid,
      balanceAfterOutstanding: event.balanceAfterOutstanding,
      actorName: event.actor?.name ?? null,
      createdAt: event.createdAt,
    })),
  };
}

/**
 * Workspace-wide finance aggregation. The period filters on the order creation
 * date; currency narrows the scope to one currency because sums across
 * currencies would be meaningless.
 */
export async function getFinanceSummary(
  user: SessionUser,
  query: FinanceSummaryQuery,
): Promise<FinanceSummary> {
  assertCanViewFinance(user);

  const parsed = financeSummaryQuerySchema.safeParse(query);

  if (!parsed.success) {
    throw new AppError("VALIDATION_ERROR", "РќРµРєРѕСЂСЂРµРєС‚РЅС‹Рµ РїР°СЂР°РјРµС‚СЂС‹ Р·Р°РїСЂРѕСЃР°", {
      details: parsed.error.issues,
    });
  }

  const { dateFrom, dateTo, currency } = parsed.data;

  const where: Prisma.OrderWhereInput = {
    workspaceId: user.workspaceId,
  };

  if (dateFrom || dateTo) {
    where.createdAt = {
      ...(dateFrom ? { gte: new Date(`${dateFrom}T00:00:00.000Z`) } : {}),
      ...(dateTo ? { lt: new Date(`${dateTo}T23:59:59.999Z`) } : {}),
    };
  }

  if (currency) {
    where.currency = currency;
  }

  const [aggregate, statusGroups, currencyGroups] = await Promise.all([
    prisma.order.aggregate({
      where,
      _count: { _all: true },
      _sum: {
        totalAmount: true,
        paidAmount: true,
        refundedAmount: true,
        netPaidAmount: true,
        outstandingAmount: true,
      },
    }),
    prisma.order.groupBy({
      by: ["paymentStatus"],
      where,
      _count: { _all: true },
      _sum: { totalAmount: true, outstandingAmount: true },
      orderBy: { paymentStatus: "asc" },
    }),
    prisma.order.groupBy({
      by: ["currency"],
      where,
      _count: { _all: true },
      _sum: {
        totalAmount: true,
        paidAmount: true,
        refundedAmount: true,
        netPaidAmount: true,
        outstandingAmount: true,
      },
      orderBy: { currency: "asc" },
    }),
  ]);

  return {
    totals: {
      orders: aggregate._count._all,
      totalAmount: aggregate._sum.totalAmount ?? ZERO,
      paidAmount: aggregate._sum.paidAmount ?? ZERO,
      refundedAmount: aggregate._sum.refundedAmount ?? ZERO,
      netPaidAmount: aggregate._sum.netPaidAmount ?? ZERO,
      outstandingAmount: aggregate._sum.outstandingAmount ?? ZERO,
    },
    statusCounts: statusGroups.map((group) => ({
      status: group.paymentStatus,
      count: group._count._all,
      totalAmount: group._sum.totalAmount ?? ZERO,
      outstandingAmount: group._sum.outstandingAmount ?? ZERO,
    })),
    byCurrency: currencyGroups.map((group) => ({
      currency: group.currency,
      orders: group._count._all,
      totalAmount: group._sum.totalAmount ?? ZERO,
      paidAmount: group._sum.paidAmount ?? ZERO,
      refundedAmount: group._sum.refundedAmount ?? ZERO,
      netPaidAmount: group._sum.netPaidAmount ?? ZERO,
      outstandingAmount: group._sum.outstandingAmount ?? ZERO,
    })),
  };
}
