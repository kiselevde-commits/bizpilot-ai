export const ROLES = ["ADMIN", "MANAGER", "OPERATOR"] as const;

export const LEAD_STATUSES = [
  "NEW",
  "ANALYZING",
  "QUALIFIED",
  "IN_PROGRESS",
  "WAITING",
  "CONVERTED",
  "REJECTED",
] as const;

export const PRIORITIES = ["LOW", "MEDIUM", "HIGH", "URGENT"] as const;

export const TASK_STATUSES = ["TODO", "IN_PROGRESS", "DONE", "CANCELLED"] as const;

export const LEAD_CATEGORIES = [
  "business_automation",
  "crm_integration",
  "ai_bot",
  "document_flow",
  "web_app",
  "other",
] as const;

export const LEAD_INTENTS = ["request", "question", "complaint", "info", "other"] as const;

export const CUSTOMER_TYPES = ["b2b", "b2c", "b2g", "unknown"] as const;

export const CONTACT_STATUSES = ["NEW", "ACTIVE", "INACTIVE"] as const;

export const AI_ANALYSIS_STATUSES = ["SUCCESS", "FAILED"] as const;

export const INTEGRATION_TYPES = ["n8n", "telegram"] as const;

export const INTEGRATION_STATUSES = ["NOT_CONFIGURED", "ACTIVE", "ERROR"] as const;

export const AUTOMATION_EVENT_STATUSES = [
  "PENDING",
  "SENT",
  "DELIVERED",
  "FAILED",
  "RETRYING",
] as const;

export const CURRENCIES = ["RUB", "USD", "EUR"] as const;

export const COMPANY_STATUSES = ["ACTIVE", "INACTIVE"] as const;

export const PROPOSAL_STATUSES = ["DRAFT", "ISSUED", "ACCEPTED", "DECLINED", "EXPIRED"] as const;

export const DISCOUNT_TYPES = ["NONE", "PERCENT", "FIXED"] as const;

export const TAX_MODES = ["NONE", "INCLUDED", "EXCLUDED"] as const;

export const ACCEPTANCE_METHODS = ["IN_PERSON", "PHONE", "EMAIL", "MESSENGER"] as const;

export const ORDER_STATUSES = ["NEW", "IN_PROGRESS", "COMPLETED", "CANCELLED"] as const;

export const PAYMENT_STATUSES = ["UNPAID", "PARTIALLY_PAID", "PAID", "REFUNDED"] as const;

export const PAYMENT_METHODS = ["BANK_TRANSFER", "CARD", "CASH", "OTHER"] as const;

export const FINANCIAL_EVENT_TYPES = ["PAYMENT_RECORDED", "REFUND_RECORDED"] as const;

export type RoleValue = (typeof ROLES)[number];
export type LeadStatusValue = (typeof LEAD_STATUSES)[number];
export type PriorityValue = (typeof PRIORITIES)[number];
export type TaskStatusValue = (typeof TASK_STATUSES)[number];
export type LeadCategoryValue = (typeof LEAD_CATEGORIES)[number];
export type LeadIntentValue = (typeof LEAD_INTENTS)[number];
export type CustomerTypeValue = (typeof CUSTOMER_TYPES)[number];
export type ContactStatusValue = (typeof CONTACT_STATUSES)[number];
export type AIAnalysisStatusValue = (typeof AI_ANALYSIS_STATUSES)[number];
export type IntegrationTypeValue = (typeof INTEGRATION_TYPES)[number];
export type IntegrationStatusValue = (typeof INTEGRATION_STATUSES)[number];
export type AutomationEventStatusValue = (typeof AUTOMATION_EVENT_STATUSES)[number];
export type CurrencyValue = (typeof CURRENCIES)[number];
export type CompanyStatusValue = (typeof COMPANY_STATUSES)[number];
export type ProposalStatusValue = (typeof PROPOSAL_STATUSES)[number];
export type DiscountTypeValue = (typeof DISCOUNT_TYPES)[number];
export type TaxModeValue = (typeof TAX_MODES)[number];
export type AcceptanceMethodValue = (typeof ACCEPTANCE_METHODS)[number];
export type OrderStatusValue = (typeof ORDER_STATUSES)[number];
export type PaymentStatusValue = (typeof PAYMENT_STATUSES)[number];
export type PaymentMethodValue = (typeof PAYMENT_METHODS)[number];
export type FinancialEventTypeValue = (typeof FINANCIAL_EVENT_TYPES)[number];
