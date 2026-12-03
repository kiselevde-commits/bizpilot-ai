import type { Role } from "@prisma/client";

export const DELETE_ROLES = ["ADMIN", "MANAGER"] as const satisfies readonly Role[];
export const AUTOMATION_ROLES = ["ADMIN", "MANAGER"] as const satisfies readonly Role[];
export const INTEGRATION_ADMIN_ROLES = ["ADMIN"] as const satisfies readonly Role[];

export const COMMERCIAL_ACCEPT_ROLES = ["ADMIN", "MANAGER"] as const satisfies readonly Role[];
export const ORDER_MANAGE_ROLES = ["ADMIN", "MANAGER"] as const satisfies readonly Role[];
export const PAYMENT_RECORD_ROLES = ["ADMIN", "MANAGER"] as const satisfies readonly Role[];
export const REFUND_PERMISSION_ROLES = ["ADMIN", "MANAGER"] as const satisfies readonly Role[];
export const FINANCE_ANALYTICS_ROLES = ["ADMIN", "MANAGER"] as const satisfies readonly Role[];
export const WORKSPACE_SETTINGS_ROLES = ["ADMIN"] as const satisfies readonly Role[];

export function canDelete(role: Role): boolean {
  return (DELETE_ROLES as readonly Role[]).includes(role);
}

export function canViewAutomation(role: Role): boolean {
  return (AUTOMATION_ROLES as readonly Role[]).includes(role);
}

export function canManageIntegrations(role: Role): boolean {
  return (INTEGRATION_ADMIN_ROLES as readonly Role[]).includes(role);
}

export function canAcceptProposal(role: Role): boolean {
  return (COMMERCIAL_ACCEPT_ROLES as readonly Role[]).includes(role);
}

export function canManageOrders(role: Role): boolean {
  return (ORDER_MANAGE_ROLES as readonly Role[]).includes(role);
}

export function canRecordPayment(role: Role): boolean {
  return (PAYMENT_RECORD_ROLES as readonly Role[]).includes(role);
}

export function canRecordRefund(role: Role): boolean {
  return (REFUND_PERMISSION_ROLES as readonly Role[]).includes(role);
}

export function canViewFinanceAnalytics(role: Role): boolean {
  return (FINANCE_ANALYTICS_ROLES as readonly Role[]).includes(role);
}

export function canManageWorkspaceSettings(role: Role): boolean {
  return (WORKSPACE_SETTINGS_ROLES as readonly Role[]).includes(role);
}
