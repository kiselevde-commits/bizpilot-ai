import { Prisma } from "@prisma/client";
import { describe, expect, it } from "vitest";
import {
  calculateDocumentTotals,
  calculateLineItem,
  calculateOrderBalance,
  formatMoney,
  toMoneyDecimal,
  toQuantityDecimal,
} from "@/lib/utils/money";

function fixed(value: Prisma.Decimal): string {
  return value.toFixed(2);
}

describe("toMoneyDecimal", () => {
  it("rounds half-up to two decimals", () => {
    expect(fixed(toMoneyDecimal("1.005"))).toBe("1.01");
    expect(fixed(toMoneyDecimal("1.004"))).toBe("1.00");
    expect(fixed(toMoneyDecimal("2.345"))).toBe("2.35");
  });

  it("normalizes floating-point artifacts", () => {
    expect(fixed(toMoneyDecimal(0.1 + 0.2))).toBe("0.30");
  });

  it("accepts Decimal, string and number inputs", () => {
    expect(fixed(toMoneyDecimal(new Prisma.Decimal("10.5")))).toBe("10.50");
    expect(fixed(toMoneyDecimal("10.5"))).toBe("10.50");
    expect(fixed(toMoneyDecimal(10.5))).toBe("10.50");
  });

  it("rejects non-finite and invalid values", () => {
    expect(() => toMoneyDecimal(Number.NaN)).toThrow(RangeError);
    expect(() => toMoneyDecimal(Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => toMoneyDecimal("not-a-number")).toThrow(RangeError);
    expect(() => toMoneyDecimal("")).toThrow(RangeError);
  });
});

describe("toQuantityDecimal", () => {
  it("keeps at most three decimals and rounds half-up", () => {
    expect(toQuantityDecimal("1.2345").toFixed(3)).toBe("1.235");
    expect(toQuantityDecimal("1.2").toFixed(3)).toBe("1.200");
  });

  it("rejects zero and negative quantities", () => {
    expect(() => toQuantityDecimal("0")).toThrow(RangeError);
    expect(() => toQuantityDecimal("-1")).toThrow(RangeError);
    expect(() => toQuantityDecimal("0.0004")).toThrow(RangeError);
  });
});

describe("formatMoney", () => {
  it("formats RUB with trailing symbol in ru-RU", () => {
    expect(formatMoney("120000", "RUB")).toBe("120\u00A0000,00\u00A0₽");
  });

  it("formats USD with a leading dollar sign", () => {
    expect(formatMoney("1500", "USD")).toBe("$1\u00A0500,00");
  });

  it("formats EUR with trailing symbol", () => {
    expect(formatMoney(1500, "EUR")).toBe("1\u00A0500,00\u00A0€");
  });

  it("rounds and formats negative amounts", () => {
    expect(formatMoney("-0.1", "RUB")).toBe("-0,10\u00A0₽");
  });
});

describe("calculateLineItem", () => {
  it("calculates subtotal, discount and total", () => {
    const item = calculateLineItem({ quantity: 3, unitPrice: "100.00", discountPercent: 10 });

    expect(fixed(item.lineSubtotal)).toBe("300.00");
    expect(fixed(item.lineDiscount)).toBe("30.00");
    expect(fixed(item.lineTotal)).toBe("270.00");
  });

  it("rounds the line subtotal half-up", () => {
    const item = calculateLineItem({ quantity: "1.005", unitPrice: "1.00" });

    expect(fixed(item.lineSubtotal)).toBe("1.01");
    expect(fixed(item.lineTotal)).toBe("1.01");
  });

  it("validates quantity, price and discount bounds", () => {
    expect(() => calculateLineItem({ quantity: 0, unitPrice: "10" })).toThrow(RangeError);
    expect(() => calculateLineItem({ quantity: 1, unitPrice: "-1" })).toThrow(RangeError);
    expect(() => calculateLineItem({ quantity: 1, unitPrice: "10", discountPercent: 101 })).toThrow(
      RangeError,
    );
    expect(() => calculateLineItem({ quantity: 1, unitPrice: "10", discountPercent: -1 })).toThrow(
      RangeError,
    );
  });
});

describe("calculateDocumentTotals", () => {
  const items = [
    { quantity: 1, unitPrice: "600.00" },
    { quantity: 2, unitPrice: "200.00" },
  ];

  it("sums line totals without floating-point drift", () => {
    const totals = calculateDocumentTotals({
      items: [
        { quantity: 1, unitPrice: "0.1" },
        { quantity: 1, unitPrice: "0.2" },
      ],
    });

    expect(fixed(totals.subtotalAmount)).toBe("0.30");
    expect(fixed(totals.totalAmount)).toBe("0.30");
  });

  it("applies no discount when type is NONE", () => {
    const totals = calculateDocumentTotals({ items, discountType: "NONE", discountValue: 500 });

    expect(fixed(totals.subtotalAmount)).toBe("1000.00");
    expect(fixed(totals.discountAmount)).toBe("0.00");
    expect(fixed(totals.totalAmount)).toBe("1000.00");
  });

  it("applies a percent discount", () => {
    const totals = calculateDocumentTotals({ items, discountType: "PERCENT", discountValue: 10 });

    expect(fixed(totals.discountAmount)).toBe("100.00");
    expect(fixed(totals.netAfterDiscount)).toBe("900.00");
    expect(fixed(totals.totalAmount)).toBe("900.00");
  });

  it("applies a fixed discount", () => {
    const totals = calculateDocumentTotals({ items, discountType: "FIXED", discountValue: "150" });

    expect(fixed(totals.discountAmount)).toBe("150.00");
    expect(fixed(totals.totalAmount)).toBe("850.00");
  });

  it("validates discount bounds", () => {
    expect(() =>
      calculateDocumentTotals({ items, discountType: "PERCENT", discountValue: 101 }),
    ).toThrow(RangeError);
    expect(() =>
      calculateDocumentTotals({ items, discountType: "PERCENT", discountValue: -1 }),
    ).toThrow(RangeError);
    expect(() =>
      calculateDocumentTotals({ items, discountType: "FIXED", discountValue: "1000.01" }),
    ).toThrow(RangeError);
  });

  it("adds excluded tax on top of the net amount", () => {
    const totals = calculateDocumentTotals({
      items,
      taxMode: "EXCLUDED",
      taxRate: 20,
    });

    expect(fixed(totals.netAfterDiscount)).toBe("1000.00");
    expect(fixed(totals.taxAmount)).toBe("200.00");
    expect(fixed(totals.totalAmount)).toBe("1200.00");
  });

  it("extracts included tax from the net amount", () => {
    const totals = calculateDocumentTotals({
      items: [{ quantity: 1, unitPrice: "1200.00" }],
      taxMode: "INCLUDED",
      taxRate: 20,
    });

    expect(fixed(totals.taxAmount)).toBe("200.00");
    expect(fixed(totals.totalAmount)).toBe("1200.00");
  });

  it("rounds included tax half-up", () => {
    const totals = calculateDocumentTotals({
      items: [{ quantity: 1, unitPrice: "100.00" }],
      taxMode: "INCLUDED",
      taxRate: 20,
    });

    expect(fixed(totals.taxAmount)).toBe("16.67");
    expect(fixed(totals.totalAmount)).toBe("100.00");
  });

  it("does not add tax when rate is zero", () => {
    const totals = calculateDocumentTotals({
      items,
      taxMode: "EXCLUDED",
      taxRate: 0,
    });

    expect(fixed(totals.taxAmount)).toBe("0.00");
    expect(fixed(totals.totalAmount)).toBe("1000.00");
  });

  it("applies discount before tax", () => {
    const totals = calculateDocumentTotals({
      items,
      discountType: "PERCENT",
      discountValue: 10,
      taxMode: "EXCLUDED",
      taxRate: 20,
    });

    expect(fixed(totals.netAfterDiscount)).toBe("900.00");
    expect(fixed(totals.taxAmount)).toBe("180.00");
    expect(fixed(totals.totalAmount)).toBe("1080.00");
  });
});

describe("calculateOrderBalance", () => {
  it("returns UNPAID when nothing has been paid", () => {
    const balance = calculateOrderBalance({
      totalAmount: "1000",
      paidAmount: 0,
      refundedAmount: 0,
    });

    expect(fixed(balance.netPaidAmount)).toBe("0.00");
    expect(fixed(balance.outstandingAmount)).toBe("1000.00");
    expect(balance.paymentStatus).toBe("UNPAID");
  });

  it("returns PARTIALLY_PAID for a partial payment", () => {
    const balance = calculateOrderBalance({
      totalAmount: "1000",
      paidAmount: "400",
      refundedAmount: 0,
    });

    expect(fixed(balance.netPaidAmount)).toBe("400.00");
    expect(fixed(balance.outstandingAmount)).toBe("600.00");
    expect(balance.paymentStatus).toBe("PARTIALLY_PAID");
  });

  it("returns PAID for a full payment", () => {
    const balance = calculateOrderBalance({
      totalAmount: "1000",
      paidAmount: "1000",
      refundedAmount: 0,
    });

    expect(fixed(balance.outstandingAmount)).toBe("0.00");
    expect(balance.paymentStatus).toBe("PAID");
  });

  it("never returns a negative outstanding amount when overpaid", () => {
    const balance = calculateOrderBalance({
      totalAmount: "1000",
      paidAmount: "1200",
      refundedAmount: 0,
    });

    expect(fixed(balance.netPaidAmount)).toBe("1200.00");
    expect(fixed(balance.outstandingAmount)).toBe("0.00");
    expect(balance.paymentStatus).toBe("PAID");
  });

  it("returns REFUNDED when the full amount is refunded", () => {
    const balance = calculateOrderBalance({
      totalAmount: "1000",
      paidAmount: "1000",
      refundedAmount: "1000",
    });

    expect(fixed(balance.netPaidAmount)).toBe("0.00");
    expect(fixed(balance.outstandingAmount)).toBe("1000.00");
    expect(balance.paymentStatus).toBe("REFUNDED");
  });

  it("returns PARTIALLY_PAID after a partial refund", () => {
    const balance = calculateOrderBalance({
      totalAmount: "1000",
      paidAmount: "1000",
      refundedAmount: "400",
    });

    expect(fixed(balance.netPaidAmount)).toBe("600.00");
    expect(fixed(balance.outstandingAmount)).toBe("400.00");
    expect(balance.paymentStatus).toBe("PARTIALLY_PAID");
  });

  it("treats a zero-total order as PAID", () => {
    const balance = calculateOrderBalance({
      totalAmount: 0,
      paidAmount: 0,
      refundedAmount: 0,
    });

    expect(fixed(balance.outstandingAmount)).toBe("0.00");
    expect(balance.paymentStatus).toBe("PAID");
  });

  it("rejects negative amounts", () => {
    expect(() =>
      calculateOrderBalance({ totalAmount: "-1", paidAmount: 0, refundedAmount: 0 }),
    ).toThrow(RangeError);
    expect(() =>
      calculateOrderBalance({ totalAmount: "10", paidAmount: "-1", refundedAmount: 0 }),
    ).toThrow(RangeError);
    expect(() =>
      calculateOrderBalance({ totalAmount: "10", paidAmount: 0, refundedAmount: "-1" }),
    ).toThrow(RangeError);
  });
});
