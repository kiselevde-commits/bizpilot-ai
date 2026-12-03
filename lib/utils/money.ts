import {
  Prisma,
  type Currency,
  type DiscountType,
  type PaymentStatus,
  type TaxMode,
} from "@prisma/client";


export type MoneyInput = Prisma.Decimal | string | number;

export type LineItemInput = {
  quantity: MoneyInput;
  unitPrice: MoneyInput;
  discountPercent?: MoneyInput;
};

export type CalculatedLineItem = {
  lineSubtotal: Prisma.Decimal;
  lineDiscount: Prisma.Decimal;
  lineTotal: Prisma.Decimal;
};

export type DocumentTotalsInput = {
  items: LineItemInput[];
  discountType?: DiscountType;
  discountValue?: MoneyInput;
  taxMode?: TaxMode;
  taxRate?: MoneyInput;
};

export type DocumentTotals = {
  items: CalculatedLineItem[];
  subtotalAmount: Prisma.Decimal;
  discountAmount: Prisma.Decimal;
  netAfterDiscount: Prisma.Decimal;
  taxAmount: Prisma.Decimal;
  totalAmount: Prisma.Decimal;
};

export type OrderBalanceInput = {
  totalAmount: MoneyInput;
  paidAmount: MoneyInput;
  refundedAmount: MoneyInput;
};

export type OrderBalance = {
  netPaidAmount: Prisma.Decimal;
  outstandingAmount: Prisma.Decimal;
  paymentStatus: PaymentStatus;
};

const ZERO = new Prisma.Decimal(0);
const HUNDRED = new Prisma.Decimal(100);
const ROUND_HALF_UP = Prisma.Decimal.ROUND_HALF_UP;

function isDecimalLike(value: unknown): value is Prisma.Decimal {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { isFinite?: unknown }).isFinite === "function" &&
    typeof (value as { toDecimalPlaces?: unknown }).toDecimalPlaces === "function"
  );
}

function parseDecimal(value: MoneyInput): Prisma.Decimal {
  if (isDecimalLike(value)) {
    // A Prisma.Decimal instance may come from another copy of the Prisma runtime.
    const decimal = new Prisma.Decimal(value.toString());

    if (!decimal.isFinite()) {
      throw new RangeError("Money value must be finite");
    }

    return decimal;
  }

  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new RangeError("Money value must be a finite number");
    }
    // Prisma.Decimal converts the number's shortest decimal representation, so
    // binary artifacts such as 0.1 + 0.2 are normalized before rounding.
    return new Prisma.Decimal(value);
  }

  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new RangeError("Money value must not be empty");
  }

  let decimal: Prisma.Decimal;
  try {
    decimal = new Prisma.Decimal(trimmed);
  } catch {
    throw new RangeError(`Invalid money value: ${value}`);
  }

  if (!decimal.isFinite()) {
    throw new RangeError("Money value must be finite");
  }

  return decimal;
}

function roundMoney(value: Prisma.Decimal): Prisma.Decimal {
  return value.toDecimalPlaces(2, ROUND_HALF_UP);
}

/**
 * Converts an amount to an exact decimal with two fraction digits (HALF_UP).
 * Never performs floating-point arithmetic on the result.
 */
export function toMoneyDecimal(value: MoneyInput): Prisma.Decimal {
  return roundMoney(parseDecimal(value));
}

/**
 * Converts a quantity to an exact decimal with at most three fraction digits.
 * Quantities must be positive.
 */
export function toQuantityDecimal(value: MoneyInput): Prisma.Decimal {
  const quantity = parseDecimal(value).toDecimalPlaces(3, ROUND_HALF_UP);

  if (!quantity.greaterThan(0)) {
    throw new RangeError("Quantity must be greater than zero");
  }

  return quantity;
}

/**
 * Formats an amount in the ru-RU locale. RUB and EUR use a trailing symbol,
 * USD uses a leading dollar sign.
 */
export function formatMoney(amount: MoneyInput, currency: Currency): string {
  const value = toMoneyDecimal(amount);
  const sign = value.isNegative() ? "-" : "";
  const absolute = value.abs().toFixed(2);
  const separatorIndex = absolute.indexOf(".");
  const integerPart = absolute.slice(0, separatorIndex);
  const fractionPart = absolute.slice(separatorIndex + 1);
  const groupedInteger = integerPart.replace(/\B(?=(\d{3})+(?!\d))/g, "\u00A0");
  const formattedNumber = `${groupedInteger},${fractionPart}`;

  if (currency === "USD") {
    return `${sign}$${formattedNumber}`;
  }

  return `${sign}${formattedNumber}\u00A0${currency === "RUB" ? "₽" : "€"}`;
}

/**
 * Calculates a single line item with exact decimal arithmetic.
 * `lineSubtotal` and `lineDiscount` are rounded HALF_UP to two decimals.
 */
export function calculateLineItem({
  quantity,
  unitPrice,
  discountPercent,
}: LineItemInput): CalculatedLineItem {
  const exactQuantity = toQuantityDecimal(quantity);
  const exactUnitPrice = toMoneyDecimal(unitPrice);

  if (exactUnitPrice.isNegative()) {
    throw new RangeError("Unit price must not be negative");
  }

  const exactDiscountPercent =
    discountPercent === undefined ? ZERO : toMoneyDecimal(discountPercent);

  if (exactDiscountPercent.isNegative() || exactDiscountPercent.greaterThan(HUNDRED)) {
    throw new RangeError("Line discount percent must be between 0 and 100");
  }

  const lineSubtotal = roundMoney(exactQuantity.times(exactUnitPrice));
  const lineDiscount = roundMoney(lineSubtotal.times(exactDiscountPercent).dividedBy(HUNDRED));
  const lineTotal = roundMoney(lineSubtotal.minus(lineDiscount));

  return { lineSubtotal, lineDiscount, lineTotal };
}

/**
 * Calculates document totals: line items, document discount, tax and total.
 * Supported discount types are NONE, PERCENT and FIXED; tax modes are NONE,
 * INCLUDED and EXCLUDED.
 */
export function calculateDocumentTotals({
  items,
  discountType = "NONE",
  discountValue = 0,
  taxMode = "NONE",
  taxRate = 0,
}: DocumentTotalsInput): DocumentTotals {
  const calculatedItems = items.map(calculateLineItem);

  const subtotalAmount = roundMoney(
    calculatedItems.reduce((sum, item) => sum.plus(item.lineTotal), ZERO),
  );

  let discountAmount = ZERO;

  if (discountType === "PERCENT") {
    const percent = toMoneyDecimal(discountValue);

    if (percent.isNegative() || percent.greaterThan(HUNDRED)) {
      throw new RangeError("Discount percent must be between 0 and 100");
    }

    discountAmount = roundMoney(subtotalAmount.times(percent).dividedBy(HUNDRED));
  } else if (discountType === "FIXED") {
    const fixedDiscount = toMoneyDecimal(discountValue);

    if (fixedDiscount.isNegative()) {
      throw new RangeError("Fixed discount must not be negative");
    }

    if (fixedDiscount.greaterThan(subtotalAmount)) {
      throw new RangeError("Fixed discount must not exceed the subtotal");
    }

    discountAmount = fixedDiscount;
  }

  const netAfterDiscount = roundMoney(subtotalAmount.minus(discountAmount));
  const rate = toMoneyDecimal(taxRate);

  if (rate.isNegative() || rate.greaterThan(HUNDRED)) {
    throw new RangeError("Tax rate must be between 0 and 100");
  }

  let taxAmount = ZERO;
  let totalAmount = netAfterDiscount;

  if (taxMode !== "NONE" && !rate.isZero()) {
    if (taxMode === "EXCLUDED") {
      taxAmount = roundMoney(netAfterDiscount.times(rate).dividedBy(HUNDRED));
      totalAmount = roundMoney(netAfterDiscount.plus(taxAmount));
    } else {
      // INCLUDED: tax is extracted from the net amount.
      taxAmount = roundMoney(netAfterDiscount.times(rate).dividedBy(HUNDRED.plus(rate)));
      totalAmount = netAfterDiscount;
    }
  }

  return {
    items: calculatedItems,
    subtotalAmount,
    discountAmount,
    netAfterDiscount,
    taxAmount,
    totalAmount,
  };
}

/**
 * Recalculates order balances after payments and refunds.
 * `outstandingAmount` never drops below zero.
 */
export function calculateOrderBalance({
  totalAmount,
  paidAmount,
  refundedAmount,
}: OrderBalanceInput): OrderBalance {
  const total = toMoneyDecimal(totalAmount);
  const paid = toMoneyDecimal(paidAmount);
  const refunded = toMoneyDecimal(refundedAmount);

  if (total.isNegative() || paid.isNegative() || refunded.isNegative()) {
    throw new RangeError("Order amounts must not be negative");
  }

  const netPaidAmount = roundMoney(paid.minus(refunded));
  const outstandingAmount = roundMoney(Prisma.Decimal.max(ZERO, total.minus(netPaidAmount)));

  let paymentStatus: PaymentStatus;

  if (paid.greaterThan(0) && netPaidAmount.isZero() && refunded.greaterThanOrEqualTo(paid)) {
    paymentStatus = "REFUNDED";
  } else if (
    (total.greaterThan(0) && netPaidAmount.greaterThanOrEqualTo(total)) ||
    total.isZero()
  ) {
    paymentStatus = "PAID";
  } else if (netPaidAmount.greaterThan(0)) {
    paymentStatus = "PARTIALLY_PAID";
  } else {
    paymentStatus = "UNPAID";
  }

  return { netPaidAmount, outstandingAmount, paymentStatus };
}
