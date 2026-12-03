import { z } from "zod";
import { Prisma } from "@prisma/client";
import { CURRENCIES } from "@/lib/constants";
import { toMoneyDecimal } from "@/lib/utils/money";

export const PAYMENT_METHODS = ["BANK_TRANSFER", "CARD", "CASH", "OTHER"] as const;

const MAX_MONEY_AMOUNT = toMoneyDecimal("99999999999.99");

/**
 * Amounts arrive as strings or numbers from JSON, and as `Prisma.Decimal` when
 * an already-transformed value is re-validated (for example inside the service,
 * which accepts both raw input from internal callers and the route-boundary
 * contract). They are normalized through exact decimal arithmetic, so a value
 * with more than two fraction digits is rejected instead of being silently
 * rounded on write.
 */
const moneyAmountSchema = z
  .union([z.string(), z.number(), z.instanceof(Prisma.Decimal)])
  .transform((value, ctx) => {
    let amount: ReturnType<typeof toMoneyDecimal>;

    try {
      amount = toMoneyDecimal(value);
    } catch {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Некорректная сумма",
      });
      return z.NEVER;
    }

    if (!amount.greaterThan(0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Сумма должна быть больше нуля",
      });
      return z.NEVER;
    }

    if (amount.decimalPlaces() > 2) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Сумма не может иметь больше двух знаков после запятой",
      });
      return z.NEVER;
    }

    if (amount.greaterThan(MAX_MONEY_AMOUNT)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Сумма слишком велика",
      });
      return z.NEVER;
    }

    return amount;
  });

const currencySchema = z.enum(CURRENCIES);

/**
 * Financial timestamps are recorded in the past or now; a future date would
 * make the ledger misleading. The upper bound is a small tolerance so a client
 * clock slightly ahead of the server does not fail the request.
 *
 * ISO strings arrive from JSON; a `Date` arrives when an already-transformed
 * value is re-validated inside the service.
 */
const PAST_TOLERANCE_MS = 5 * 60 * 1000;

const pastOrNowDateTime = z
  .union([
    z.string().trim().min(1, "Укажите дату"),
    z.date(),
  ])
  .transform((value, ctx) => {
    const date = value instanceof Date ? value : new Date(value);

    if (Number.isNaN(date.getTime())) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Некорректная дата",
      });
      return z.NEVER;
    }

    if (date.getTime() > Date.now() + PAST_TOLERANCE_MS) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Дата не может быть в будущем",
      });
      return z.NEVER;
    }

    return date;
  });

const optionalIdempotencyKey = z.preprocess(
  (value) =>
    typeof value === "string" && value.trim().length === 0 ? undefined : value,
  z.string().trim().min(1).max(100).optional(),
);

const optionalComment = z.preprocess(
  (value) =>
    typeof value === "string" && value.trim().length === 0 ? undefined : value,
  z.string().trim().max(2000).optional(),
);

export const paymentCreateSchema = z
  .object({
    amount: moneyAmountSchema,
    currency: currencySchema.optional(),
    paidAt: pastOrNowDateTime,
    method: z.enum(PAYMENT_METHODS),
    comment: optionalComment,
    idempotencyKey: optionalIdempotencyKey,
  })
  .strict();

export type PaymentCreateInput = z.infer<typeof paymentCreateSchema>;

export const refundCreateSchema = z
  .object({
    amount: moneyAmountSchema,
    reason: z.string().trim().min(3, "Укажите причину возврата").max(500),
    comment: optionalComment,
    refundedAt: pastOrNowDateTime,
    idempotencyKey: optionalIdempotencyKey,
  })
  .strict();

export type RefundCreateInput = z.infer<typeof refundCreateSchema>;

const optionalIsoDate = z.preprocess(
  (value) =>
    typeof value === "string" && value.trim().length === 0 ? undefined : value,
  z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Ожидается дата в формате ГГГГ-ММ-ДД")
    .refine((value) => !Number.isNaN(new Date(`${value}T00:00:00.000Z`).getTime()), {
      message: "Некорректная дата",
    })
    .optional(),
);

export const financeSummaryQuerySchema = z
  .object({
    dateFrom: optionalIsoDate,
    dateTo: optionalIsoDate,
    currency: currencySchema.optional(),
  })
  .strict()
  .refine(
    (data) => {
      if (!data.dateFrom || !data.dateTo) {
        return true;
      }

      return data.dateFrom <= data.dateTo;
    },
    {
      message: "Начало периода не может быть позже окончания",
      path: ["dateFrom"],
    },
  );

export type FinanceSummaryQuery = z.infer<typeof financeSummaryQuerySchema>;
