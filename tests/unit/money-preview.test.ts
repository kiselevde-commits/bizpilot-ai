import { describe, expect, it } from "vitest";
import {
  calculateDocumentTotals,
  calculateLineItem,
  formatMoney,
} from "@/lib/utils/money";
import {
  calculatePreviewDocumentTotals,
  calculatePreviewLineItem,
  formatPreviewMoney,
} from "@/lib/utils/money-client";

type PreviewCase = {
  name: string;
  input: {
    items: Array<{
      quantity: string;
      unitPrice: string;
      discountPercent?: string;
    }>;
    discountType?: "NONE" | "PERCENT" | "FIXED";
    discountValue?: string;
    taxMode?: "NONE" | "INCLUDED" | "EXCLUDED";
    taxRate?: string;
  };
};

const CASES: PreviewCase[] = [
  {
    name: "line discount without document discount or tax",
    input: {
      items: [{ quantity: "2", unitPrice: "1000.50", discountPercent: "10" }],
    },
  },
  {
    name: "document percent discount with tax excluded",
    input: {
      items: [
        { quantity: "2", unitPrice: "1000.50", discountPercent: "10" },
        { quantity: "1.5", unitPrice: "799.99", discountPercent: "0" },
      ],
      discountType: "PERCENT",
      discountValue: "5",
      taxMode: "EXCLUDED",
      taxRate: "20",
    },
  },
  {
    name: "fixed discount with tax included",
    input: {
      items: [
        { quantity: "3", unitPrice: "99.99", discountPercent: "7.5" },
        { quantity: "0.25", unitPrice: "12000", discountPercent: "0" },
      ],
      discountType: "FIXED",
      discountValue: "100",
      taxMode: "INCLUDED",
      taxRate: "20",
    },
  },
  {
    name: "half-up rounding edge cases",
    input: {
      items: [
        { quantity: "0.0005", unitPrice: "0.005", discountPercent: "0" },
        { quantity: "1", unitPrice: "0.005", discountPercent: "0" },
      ],
      discountType: "PERCENT",
      discountValue: "0.5",
      taxMode: "EXCLUDED",
      taxRate: "20",
    },
  },
  {
    name: "tax modes without items discount",
    input: {
      items: [{ quantity: "10", unitPrice: "333.33" }],
      taxMode: "INCLUDED",
      taxRate: "20",
    },
  },
];

describe("money preview helpers", () => {
  it("calculates a line item exactly like the server helper", () => {
    const cases = [
      { quantity: "2", unitPrice: "1000.50", discountPercent: "10" },
      { quantity: "0.0005", unitPrice: "0.005", discountPercent: "0" },
      { quantity: "7.125", unitPrice: "19.99", discountPercent: "33.33" },
    ];

    for (const input of cases) {
      const expected = calculateLineItem(input);
      const preview = calculatePreviewLineItem(input);

      expect(preview.lineSubtotal).toBe(expected.lineSubtotal.toFixed(2));
      expect(preview.lineDiscount).toBe(expected.lineDiscount.toFixed(2));
      expect(preview.lineTotal).toBe(expected.lineTotal.toFixed(2));
    }
  });

  it.each(CASES)("matches server totals: $name", ({ input }) => {
    const expected = calculateDocumentTotals(input);
    const preview = calculatePreviewDocumentTotals(input);

    expect(preview.subtotalAmount).toBe(expected.subtotalAmount.toFixed(2));
    expect(preview.discountAmount).toBe(expected.discountAmount.toFixed(2));
    expect(preview.taxAmount).toBe(expected.taxAmount.toFixed(2));
    expect(preview.totalAmount).toBe(expected.totalAmount.toFixed(2));
    expect(preview.items.map((item) => item.lineTotal)).toEqual(
      expected.items.map((item) => item.lineTotal.toFixed(2)),
    );
  });

  it("formats money exactly like formatMoney for every currency", () => {
    const totals = calculateDocumentTotals({
      items: [{ quantity: "3", unitPrice: "1234.56", discountPercent: "3.5" }],
      discountType: "PERCENT",
      discountValue: "7.25",
      taxMode: "EXCLUDED",
      taxRate: "20",
    });
    const preview = calculatePreviewDocumentTotals({
      items: [{ quantity: "3", unitPrice: "1234.56", discountPercent: "3.5" }],
      discountType: "PERCENT",
      discountValue: "7.25",
      taxMode: "EXCLUDED",
      taxRate: "20",
    });

    for (const currency of ["RUB", "USD", "EUR"] as const) {
      expect(formatPreviewMoney(preview.totalAmount, currency)).toBe(
        formatMoney(totals.totalAmount, currency),
      );
      expect(formatPreviewMoney(preview.subtotalAmount, currency)).toBe(
        formatMoney(totals.subtotalAmount, currency),
      );
    }
  });

  it("rejects invalid input the same way as the server helper", () => {
    expect(() =>
      calculatePreviewDocumentTotals({
        items: [{ quantity: "0", unitPrice: "100" }],
      }),
    ).toThrow(RangeError);

    expect(() =>
      calculatePreviewDocumentTotals({
        items: [{ quantity: "1", unitPrice: "-1" }],
      }),
    ).toThrow(RangeError);

    expect(() =>
      calculatePreviewDocumentTotals({
        items: [{ quantity: "1", unitPrice: "100" }],
        discountType: "FIXED",
        discountValue: "200",
      }),
    ).toThrow(RangeError);

    expect(() =>
      calculatePreviewDocumentTotals({
        items: [{ quantity: "1", unitPrice: "100" }],
        taxMode: "EXCLUDED",
        taxRate: "120",
      }),
    ).toThrow(RangeError);
  });
});
