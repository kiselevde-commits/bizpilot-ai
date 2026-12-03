import { describe, expect, it } from "vitest";
import type { Role } from "@prisma/client";
import {
  canAcceptProposal,
  canDelete,
  canManageIntegrations,
  canManageOrders,
  canManageWorkspaceSettings,
  canRecordPayment,
  canRecordRefund,
  canViewAutomation,
  canViewFinanceAnalytics,
} from "@/lib/auth/roles";

describe("role helpers", () => {
  it("canDelete: ADMIN/MANAGER true, OPERATOR false", () => {
    expect(canDelete("ADMIN")).toBe(true);
    expect(canDelete("MANAGER")).toBe(true);
    expect(canDelete("OPERATOR")).toBe(false);
  });

  it("canViewAutomation: ADMIN/MANAGER true, OPERATOR false", () => {
    expect(canViewAutomation("ADMIN")).toBe(true);
    expect(canViewAutomation("MANAGER")).toBe(true);
    expect(canViewAutomation("OPERATOR")).toBe(false);
  });

  it("canManageIntegrations: ADMIN true only", () => {
    expect(canManageIntegrations("ADMIN")).toBe(true);
    expect(canManageIntegrations("MANAGER")).toBe(false);
    expect(canManageIntegrations("OPERATOR")).toBe(false);
  });

  it("canAcceptProposal: ADMIN/MANAGER true, OPERATOR false", () => {
    expect(canAcceptProposal("ADMIN")).toBe(true);
    expect(canAcceptProposal("MANAGER")).toBe(true);
    expect(canAcceptProposal("OPERATOR")).toBe(false);
  });

  it("canManageOrders: ADMIN/MANAGER true, OPERATOR false", () => {
    expect(canManageOrders("ADMIN")).toBe(true);
    expect(canManageOrders("MANAGER")).toBe(true);
    expect(canManageOrders("OPERATOR")).toBe(false);
  });

  it("canRecordPayment: ADMIN/MANAGER true, OPERATOR false", () => {
    expect(canRecordPayment("ADMIN")).toBe(true);
    expect(canRecordPayment("MANAGER")).toBe(true);
    expect(canRecordPayment("OPERATOR")).toBe(false);
  });

  it("canRecordRefund: ADMIN/MANAGER true, OPERATOR false", () => {
    expect(canRecordRefund("ADMIN")).toBe(true);
    expect(canRecordRefund("MANAGER")).toBe(true);
    expect(canRecordRefund("OPERATOR")).toBe(false);
  });

  it("canViewFinanceAnalytics: ADMIN/MANAGER true, OPERATOR false", () => {
    expect(canViewFinanceAnalytics("ADMIN")).toBe(true);
    expect(canViewFinanceAnalytics("MANAGER")).toBe(true);
    expect(canViewFinanceAnalytics("OPERATOR")).toBe(false);
  });

  it("canManageWorkspaceSettings: ADMIN true only", () => {
    expect(canManageWorkspaceSettings("ADMIN")).toBe(true);
    expect(canManageWorkspaceSettings("MANAGER")).toBe(false);
    expect(canManageWorkspaceSettings("OPERATOR")).toBe(false);
  });
});

it("Role type accepts all enum values", () => {
  const roles: Role[] = ["ADMIN", "MANAGER", "OPERATOR"];
  expect(roles).toHaveLength(3);
});
