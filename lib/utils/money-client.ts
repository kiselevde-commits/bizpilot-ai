import type { CurrencyValue, DiscountTypeValue, TaxModeValue } from "@/lib/constants";

/**
 * Browser-safe exact money helpers for live previews in the proposal builder.
 *
 * The authoritative calculation always happens on the server with
 * `lib/utils/money.ts`. This module mirrors the same HALF_UP rounding rules
 * using BigInt scaled integers instead of floating point and avoids importing
 * the Prisma runtime into the client bundle. Parity is covered by unit tests.
 */

export type PreviewMoneyInput = string | number;

export type PreviewLineInput = {
  quantity: PreviewMoneyInput;
  unitPrice: PreviewMoneyInput;
  discountPercent?: PreviewMoneyInput;
};

export type PreviewLineTotals = {
  lineSubtotal: string;
  lineDiscount: string;
  lineTotal: string;
};

export type PreviewDocumentTotals = {
  items: PreviewLineTotals[];
  subtotalAmount: string;
  discountAmount: string;
  taxAmount: string;
  totalAmount: string;
};

const MONEY_SCALE = 2;
const QUANTITY_SCALE = 3;
const HUNDRED_SCALED = 10000n;

function toText(value: PreviewMoneyInput): string {
  return typeof value === "number" ? String(value) : value.trim();
}

function parseScaled(value: PreviewMoneyInput, scale: number): bigint {
  const text = toText(value);

  if (!/^-?\d+(\.\d+)?$/.test(text)) {
    throw new RangeError("Value must be a finite decimal");
  }

  const negative = text.startsWith("-");
  const unsigned = negative ? text.slice(1) : text;
  const [integerPart = "0", rawFraction = ""] = unsigned.split(".");
  const fraction = rawFraction.padEnd(scale + 1, "0");
  const kept = fraction.slice(0, scale);
  const nextDigit = fraction.charAt(scale);

  let scaled = BigInt(integerPart + kept);

  if (nextDigit >= "5") {
    scaled += 1n;
  }

  return negative ? -scaled : scaled;
}

function toMoneyScaled(value: PreviewMoneyInput): bigint {
  return parseScaled(value, MONEY_SCALE);
}

function toQuantityScaled(value: PreviewMoneyInput): bigint {
  const scaled = parseScaled(value, QUANTITY_SCALE);

  if (scaled <= 0n) {
    throw new RangeError("Quantity must be greater than zero");
  }

  return scaled;
}

function divRoundHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) {
    throw new RangeError("Invalid denominator");
  }

  const negative = numerator < 0n;
  const absolute = negative ? -numerator : numerator;
  const quotient = absolute / denominator;
  const remainder = absolute % denominator;
  const rounded = remainder * 2n >= denominator ? quotient + 1n : quotient;

  return negative ? -rounded : rounded;
}

function moneyToString(scaled: bigint): string {
  const negative = scaled < 0n;
  const absolute = negative ? -scaled : scaled;
  const integerPart = absolute / 100n;
  const fractionPart = (absolute % 100n).toString().padStart(2, "0");

  return `${negative ? "-" : ""}${integerPart}.${fractionPart}`;
}

export function calculatePreviewLineItem({
  quantity,
  unitPrice,
  discountPercent,
}: PreviewLineInput): PreviewLineTotals {
  const quantityScaled = toQuantityScaled(quantity);
  const unitPriceScaled = toMoneyScaled(unitPrice);

  if (unitPriceScaled < 0n) {
    throw new RangeError("Unit price must not be negative");
  }

  const discountScaled =
    discountPercent === undefined ? 0n : toMoneyScaled(discountPercent);

  if (discountScaled < 0n || discountScaled > HUNDRED_SCALED) {
    throw new RangeError("Line discount percent must be between 0 and 100");
  }

  const lineSubtotal = divRoundHalfUp(quantityScaled * unitPriceScaled, 1000n);
  const lineDiscount = divRoundHalfUp(lineSubtotal * discountScaled, HUNDRED_SCALED);
  const lineTotal = lineSubtotal - lineDiscount;

  return {
    lineSubtotal: moneyToString(lineSubtotal),
    lineDiscount: moneyToString(lineDiscount),
    lineTotal: moneyToString(lineTotal),
  };
}

export function calculatePreviewDocumentTotals(input: {
  items: PreviewLineInput[];
  discountType?: DiscountTypeValue;
  discountValue?: PreviewMoneyInput;
  taxMode?: TaxModeValue;
  taxRate?: PreviewMoneyInput;
}): PreviewDocumentTotals {
  const items = input.items.map(calculatePreviewLineItem);
  const subtotal = items.reduce(
    (sum, item) => sum + toMoneyScaled(item.lineTotal),
    0n,
  );

  const discountType = input.discountType ?? "NONE";
  let discount = 0n;

  if (discountType === "PERCENT") {
    const percent = toMoneyScaled(input.discountValue ?? 0);

    if (percent < 0n || percent > HUNDRED_SCALED) {
      throw new RangeError("Discount percent must be between 0 and 100");
    }

    discount = divRoundHalfUp(subtotal * percent, HUNDRED_SCALED);
  } else if (discountType === "FIXED") {
    const fixed = toMoneyScaled(input.discountValue ?? 0);

    if (fixed < 0n) {
      throw new RangeError("Fixed discount must not be negative");
    }

    if (fixed > subtotal) {
      throw new RangeError("Fixed discount must not exceed the subtotal");
    }

    discount = fixed;
  }

  const net = subtotal - discount;
  const taxMode = input.taxMode ?? "NONE";
  const rate = toMoneyScaled(input.taxRate ?? 0);

  if (rate < 0n || rate > HUNDRED_SCALED) {
    throw new RangeError("Tax rate must be between 0 and 100");
  }

  let tax = 0n;
  let total = net;

  if (taxMode !== "NONE" && rate !== 0n) {
    if (taxMode === "EXCLUDED") {
      tax = divRoundHalfUp(net * rate, HUNDRED_SCALED);
      total = net + tax;
    } else {
      tax = divRoundHalfUp(net * rate, HUNDRED_SCALED + rate);
      total = net;
    }
  }

  return {
    items,
    subtotalAmount: moneyToString(subtotal),
    discountAmount: moneyToString(discount),
    taxAmount: moneyToString(tax),
    totalAmount: moneyToString(total),
  };
}

/**
 * Formats an already scaled amount (for example `"1800.90"`).
 * Mirrors `formatMoney` from `lib/utils/money.ts`.
 */
export function formatPreviewMoney(amount: string, currency: CurrencyValue): string {
  const scaled = toMoneyScaled(amount);
  const negative = scaled < 0n;
  const absolute = negative ? -scaled : scaled;
  const integerPart = (absolute / 100n).toString();
  const fractionPart = (absolute % 100n).toString().padStart(2, "0");
  const groupedInteger = integerPart.replace(/\B(?=(\d{3})+(?!\d))/g, "\u00A0");
  const sign = negative ? "-" : "";

  if (currency === "USD") {
    return `${sign}$${groupedInteger},${fractionPart}`;
  }

  return `${sign}${groupedInteger},${fractionPart}\u00A0${currency === "RUB" ? "₽" : "€"}`;
}
