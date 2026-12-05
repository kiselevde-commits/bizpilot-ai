import type {
  AcceptanceMethod,
  AutomationEventStatus,
  CompanyStatus,
  ContactStatus,
  Currency,
  DiscountType,
  FinancialEventType,
  IntegrationStatus,
  LeadStatus,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  Priority,
  ProposalStatus,
  Role,
  TaskStatus,
  TaxMode,
} from "@prisma/client";

export const ROLE_LABELS: Record<Role, string> = {
  ADMIN: "Администратор",
  MANAGER: "Менеджер",
  OPERATOR: "Оператор",
};

export const LEAD_STATUS_LABELS: Record<LeadStatus, string> = {
  NEW: "Новая",
  ANALYZING: "В анализе",
  QUALIFIED: "Квалифицирована",
  IN_PROGRESS: "В работе",
  WAITING: "Ожидание",
  CONVERTED: "Конвертирована",
  REJECTED: "Отклонена",
};

export const PRIORITY_LABELS: Record<Priority, string> = {
  LOW: "Низкий",
  MEDIUM: "Средний",
  HIGH: "Высокий",
  URGENT: "Срочный",
};

export const TASK_STATUS_LABELS: Record<TaskStatus, string> = {
  TODO: "К выполнению",
  IN_PROGRESS: "В работе",
  DONE: "Выполнена",
  CANCELLED: "Отменена",
};

export const CONTACT_STATUS_LABELS: Record<ContactStatus, string> = {
  NEW: "Новый",
  ACTIVE: "Активный",
  INACTIVE: "Неактивный",
};

export const LEAD_CATEGORY_LABELS: Record<string, string> = {
  business_automation: "Бизнес-автоматизация",
  crm_integration: "Интеграция CRM",
  ai_bot: "AI-бот",
  document_flow: "Документооборот",
  web_app: "Веб-приложение",
  other: "Другое",
};

export const LEAD_INTENT_LABELS: Record<string, string> = {
  request: "Запрос",
  question: "Вопрос",
  complaint: "Жалоба",
  info: "Информация",
  other: "Другое",
};

export const CUSTOMER_TYPE_LABELS: Record<string, string> = {
  b2b: "B2B",
  b2c: "B2C",
  b2g: "B2G",
  unknown: "Неизвестно",
};

export const AUTOMATION_STATUS_LABELS: Record<AutomationEventStatus, string> = {
  PENDING: "Ожидает отправки",
  SENT: "Принято n8n",
  DELIVERED: "Доставлено",
  RETRYING: "Ожидает повтора",
  FAILED: "Ошибка",
};

export const INTEGRATION_STATUS_LABELS: Record<IntegrationStatus, string> = {
  NOT_CONFIGURED: "Не настроено",
  ACTIVE: "Активно",
  ERROR: "Ошибка",
};

export const COMPANY_STATUS_LABELS: Record<CompanyStatus, string> = {
  ACTIVE: "Активна",
  INACTIVE: "Неактивна",
};

export const PROPOSAL_STATUS_LABELS: Record<ProposalStatus, string> = {
  DRAFT: "Черновик",
  ISSUED: "Выставлено",
  ACCEPTED: "Принято",
  DECLINED: "Отклонено",
  EXPIRED: "Истекло",
};

export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  NEW: "Новый",
  IN_PROGRESS: "В работе",
  COMPLETED: "Завершён",
  CANCELLED: "Отменён",
};

export const PAYMENT_STATUS_LABELS: Record<PaymentStatus, string> = {
  UNPAID: "Не оплачен",
  PARTIALLY_PAID: "Частично оплачен",
  PAID: "Оплачен",
  REFUNDED: "Возвращён",
};

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  BANK_TRANSFER: "Банковский перевод",
  CARD: "Карта",
  CASH: "Наличные",
  OTHER: "Другое",
};

export const ACCEPTANCE_METHOD_LABELS: Record<AcceptanceMethod, string> = {
  IN_PERSON: "Лично",
  PHONE: "По телефону",
  EMAIL: "По email",
  MESSENGER: "В мессенджере",
};

export const DISCOUNT_TYPE_LABELS: Record<DiscountType, string> = {
  NONE: "Без скидки",
  PERCENT: "Процент",
  FIXED: "Фиксированная",
};

export const TAX_MODE_LABELS: Record<TaxMode, string> = {
  NONE: "Без налога",
  INCLUDED: "Включён в цену",
  EXCLUDED: "Сверху",
};

export const FINANCIAL_EVENT_TYPE_LABELS: Record<FinancialEventType, string> = {
  PAYMENT_RECORDED: "Платёж",
  REFUND_RECORDED: "Возврат",
};

export const CURRENCY_LABELS: Record<Currency, string> = {
  RUB: "Рубль",
  USD: "Доллар",
  EUR: "Евро",
};

export function formatDateTime(value: Date | string): string {
  return new Intl.DateTimeFormat("ru-RU", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

export function formatQuantity(value: string | number | { toString(): string }): string {
  const raw =
    typeof value === "string" || typeof value === "number" ? String(value) : value.toString();
  const [integerPart = "0", fractionPart = ""] = raw.split(".");
  const trimmedFraction = fractionPart.replace(/0+$/, "");

  return trimmedFraction ? `${integerPart},${trimmedFraction}` : integerPart;
}

export function formatDate(value: Date | string): string {
  return new Intl.DateTimeFormat("ru-RU", { dateStyle: "medium" }).format(new Date(value));
}

export function formatDateTimeLocalInput(value: Date | string): string {
  const date = new Date(value);
  const pad = (n: number) => String(n).padStart(2, "0");

  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Maximum number of breakdown keys rendered in the UI. */
export const MAX_SCORE_BREAKDOWN_ENTRIES = 10;

/** Russian labels for the scoreBreakdown keys produced by the AI schema. */
export const SCORE_BREAKDOWN_LABELS: Record<string, string> = {
  relevance: "Релевантность",
  urgency: "Срочность",
  budget: "Бюджет",
  fit: "Соответствие ICP",
  authority: "ЛПР",
  clarity: "Ясность запроса",
  intent: "Намерение",
  timeline: "Сроки",
  size: "Масштаб",
  need: "Потребность",
};

export type ScoreBreakdownEntry = { key: string; value: number };

/**
 * Reads a persisted `scoreBreakdown` JSON value for display.
 *
 * Storage is untrusted for rendering purposes: values may come from an older
 * schema, a manual edit or an AI response that was applied before validation.
 * Non-objects, non-finite numbers, negatives and values above 100 are dropped
 * instead of being clamped, so the UI never shows a bar it cannot justify. Keys
 * are truncated to 10 entries to keep the card compact.
 */
export function parseScoreBreakdown(raw: unknown): ScoreBreakdownEntry[] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return [];
  }

  const entries: ScoreBreakdownEntry[] = [];

  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const trimmedKey = key.trim();

    if (trimmedKey.length === 0) {
      continue;
    }

    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100) {
      continue;
    }

    entries.push({ key: trimmedKey, value });

    if (entries.length >= MAX_SCORE_BREAKDOWN_ENTRIES) {
      break;
    }
  }

  return entries;
}

/** Display label for a breakdown key; unknown keys are humanized. */
export function humanizeBreakdownKey(key: string): string {
  const mapped = SCORE_BREAKDOWN_LABELS[key.trim().toLowerCase()];
  if (mapped) return mapped;

  const normalized = key.replace(/[_-]+/g, " ").trim();

  return normalized.length > 0
    ? normalized.charAt(0).toUpperCase() + normalized.slice(1)
    : "Фактор";
}
