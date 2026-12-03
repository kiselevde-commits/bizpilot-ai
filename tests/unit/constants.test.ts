import { describe, expect, it } from "vitest";
import type { Role } from "@prisma/client";
import {
  ACCEPTANCE_METHODS,
  AI_ANALYSIS_STATUSES,
  AUTOMATION_EVENT_STATUSES,
  COMPANY_STATUSES,
  CONTACT_STATUSES,
  CURRENCIES,
  CUSTOMER_TYPES,
  DISCOUNT_TYPES,
  FINANCIAL_EVENT_TYPES,
  INTEGRATION_STATUSES,
  INTEGRATION_TYPES,
  LEAD_CATEGORIES,
  LEAD_INTENTS,
  LEAD_STATUSES,
  ORDER_STATUSES,
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
  PRIORITIES,
  PROPOSAL_STATUSES,
  ROLES,
  TASK_STATUSES,
  TAX_MODES,
} from "@/lib/constants";

describe("constants parity with Prisma enums", () => {
  it("ROLES", () => {
    expect(ROLES).toEqual(["ADMIN", "MANAGER", "OPERATOR"]);
  });

  it("LEAD_STATUSES", () => {
    expect(LEAD_STATUSES).toEqual([
      "NEW",
      "ANALYZING",
      "QUALIFIED",
      "IN_PROGRESS",
      "WAITING",
      "CONVERTED",
      "REJECTED",
    ]);
  });

  it("PRIORITIES", () => {
    expect(PRIORITIES).toEqual(["LOW", "MEDIUM", "HIGH", "URGENT"]);
  });

  it("TASK_STATUSES", () => {
    expect(TASK_STATUSES).toEqual(["TODO", "IN_PROGRESS", "DONE", "CANCELLED"]);
  });

  it("LEAD_CATEGORIES", () => {
    expect(LEAD_CATEGORIES).toEqual([
      "business_automation",
      "crm_integration",
      "ai_bot",
      "document_flow",
      "web_app",
      "other",
    ]);
  });

  it("LEAD_INTENTS", () => {
    expect(LEAD_INTENTS).toEqual(["request", "question", "complaint", "info", "other"]);
  });

  it("CUSTOMER_TYPES", () => {
    expect(CUSTOMER_TYPES).toEqual(["b2b", "b2c", "b2g", "unknown"]);
  });

  it("CONTACT_STATUSES", () => {
    expect(CONTACT_STATUSES).toEqual(["NEW", "ACTIVE", "INACTIVE"]);
  });

  it("AI_ANALYSIS_STATUSES", () => {
    expect(AI_ANALYSIS_STATUSES).toEqual(["SUCCESS", "FAILED"]);
  });

  it("INTEGRATION_TYPES", () => {
    expect(INTEGRATION_TYPES).toEqual(["n8n", "telegram"]);
  });

  it("INTEGRATION_STATUSES", () => {
    expect(INTEGRATION_STATUSES).toEqual(["NOT_CONFIGURED", "ACTIVE", "ERROR"]);
  });

  it("AUTOMATION_EVENT_STATUSES", () => {
    expect(AUTOMATION_EVENT_STATUSES).toEqual([
      "PENDING",
      "SENT",
      "DELIVERED",
      "FAILED",
      "RETRYING",
    ]);
  });

  it("CURRENCIES", () => {
    expect(CURRENCIES).toEqual(["RUB", "USD", "EUR"]);
  });

  it("COMPANY_STATUSES", () => {
    expect(COMPANY_STATUSES).toEqual(["ACTIVE", "INACTIVE"]);
  });

  it("PROPOSAL_STATUSES", () => {
    expect(PROPOSAL_STATUSES).toEqual(["DRAFT", "ISSUED", "ACCEPTED", "DECLINED", "EXPIRED"]);
  });

  it("DISCOUNT_TYPES", () => {
    expect(DISCOUNT_TYPES).toEqual(["NONE", "PERCENT", "FIXED"]);
  });

  it("TAX_MODES", () => {
    expect(TAX_MODES).toEqual(["NONE", "INCLUDED", "EXCLUDED"]);
  });

  it("ACCEPTANCE_METHODS", () => {
    expect(ACCEPTANCE_METHODS).toEqual(["IN_PERSON", "PHONE", "EMAIL", "MESSENGER"]);
  });

  it("ORDER_STATUSES", () => {
    expect(ORDER_STATUSES).toEqual(["NEW", "IN_PROGRESS", "COMPLETED", "CANCELLED"]);
  });

  it("PAYMENT_STATUSES", () => {
    expect(PAYMENT_STATUSES).toEqual(["UNPAID", "PARTIALLY_PAID", "PAID", "REFUNDED"]);
  });

  it("PAYMENT_METHODS", () => {
    expect(PAYMENT_METHODS).toEqual(["BANK_TRANSFER", "CARD", "CASH", "OTHER"]);
  });

  it("FINANCIAL_EVENT_TYPES", () => {
    expect(FINANCIAL_EVENT_TYPES).toEqual(["PAYMENT_RECORDED", "REFUND_RECORDED"]);
  });
});

it("Role type is exported from Prisma", () => {
  const role: Role = "ADMIN";
  expect(role).toBe("ADMIN");
});
