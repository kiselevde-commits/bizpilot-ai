import { z } from "zod";
import { getIntegrationEnabled } from "@/lib/integrations/n8n";
import { LEAD_CATEGORIES, LEAD_STATUSES, PRIORITIES } from "@/lib/constants";

export const LEAD_CREATED_EVENT_TYPE = "lead.created";
export const LEAD_UPDATED_EVENT_TYPE = "lead.updated";
export const LEAD_STATUS_CHANGED_EVENT_TYPE = "lead.status_changed";

/**
 * Outbound payload contract. It intentionally contains only the notification
 * fields: no workspace, actor, lead id, score, summary or contact data.
 */
export type LeadEventLeadSnapshot = {
  title: string;
  status: string;
  priority: string;
  category: string;
};

export type LeadEventPayload = {
  lead: LeadEventLeadSnapshot;
  url: string | null;
  /** Set only for lead.status_changed; always null for lead.created/lead.updated. */
  oldStatus: string | null;
  /** Set only for lead.status_changed; always null for lead.created/lead.updated. */
  newStatus: string | null;
};

export type BuildLeadEventPayloadInput = {
  lead: {
    title: string;
    status: string;
    priority: string;
    category: string | null;
  };
  /** Used only to build the public link; it never enters the payload. */
  leadId: string;
  oldStatus: string | null;
  newStatus: string | null;
  appBaseUrl: string | null | undefined;
};

const DEFAULT_CATEGORY = "other";

/**
 * Stable idempotency key for the outbox event. It must never change on retry.
 */
export function buildLeadCreatedIdempotencyKey(leadId: string): string {
  return `${LEAD_CREATED_EVENT_TYPE}:${leadId}`;
}

function requireUniqueSegment(unique: string): string {
  const trimmed = unique?.trim();

  if (!trimmed) {
    throw new Error("unique key segment is required");
  }

  return trimmed;
}

/**
 * Idempotency key for a `lead.updated` event. `unique` must differ per attempt
 * (for example a UUID), otherwise a second update would be deduplicated.
 */
export function buildLeadUpdatedIdempotencyKey(leadId: string, unique: string): string {
  return `${LEAD_UPDATED_EVENT_TYPE}:${leadId}:${requireUniqueSegment(unique)}`;
}

/**
 * Idempotency key for a `lead.status_changed` event. `unique` must differ per
 * attempt (for example a UUID).
 */
export function buildLeadStatusChangedIdempotencyKey(leadId: string, unique: string): string {
  return `${LEAD_STATUS_CHANGED_EVENT_TYPE}:${leadId}:${requireUniqueSegment(unique)}`;
}

/**
 * Single gate before a lead event is written to the outbox. Callers
 * (services/lead.service.ts) must not duplicate the feature-flag check; this
 * wrapper only delegates to getIntegrationEnabled so there is one source of
 * truth for the env read.
 */
export function shouldEmitLeadEvents(env: Record<string, string | undefined> = process.env): boolean {
  return getIntegrationEnabled(env);
}

function normalizeBaseUrl(value: string | null | undefined): string | null {
  const trimmed = value?.trim();

  if (!trimmed) {
    return null;
  }

  try {
    const parsed = new URL(trimmed);

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }

    return trimmed.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

/**
 * The payload contract has no nullable category. Unclassified leads use the
 * designated `other` value instead of inventing a classification.
 */
function normalizeCategory(value: string | null): string {
  const trimmed = value?.trim();

  if (trimmed && (LEAD_CATEGORIES as readonly string[]).includes(trimmed)) {
    return trimmed;
  }

  return DEFAULT_CATEGORY;
}

/**
 * Payload sent to n8n and ultimately to Telegram. It intentionally contains only
 * the fields required by the notification and never the lead message, email,
 * phone, workspace, actor, score or summary.
 */
export function buildLeadEventPayload(
  input: BuildLeadEventPayloadInput,
): LeadEventPayload {
  const baseUrl = normalizeBaseUrl(input.appBaseUrl);
  const url = baseUrl ? `${baseUrl}/leads/${input.leadId}` : null;

  return {
    lead: {
      title: input.lead.title.slice(0, 255),
      status: input.lead.status,
      priority: input.lead.priority,
      category: normalizeCategory(input.lead.category),
    },
    url,
    oldStatus: input.oldStatus,
    newStatus: input.newStatus,
  };
}

const leadEventLeadSchema = z.strictObject({
  title: z.string().min(1).max(255),
  status: z.enum(LEAD_STATUSES),
  priority: z.enum(PRIORITIES),
  category: z.enum(LEAD_CATEGORIES),
});

const leadEventUrlSchema = z
  .union([z.url().max(2048), z.literal("")])
  .transform((value) => (value === "" ? null : value))
  .nullable();

/**
 * Strict outbound payload schema: unknown keys (including a legacy `data`
 * wrapper) fail validation instead of being forwarded to n8n.
 */
export const leadEventPayloadSchema = z.strictObject({
  lead: leadEventLeadSchema,
  url: leadEventUrlSchema,
  oldStatus: z.enum(LEAD_STATUSES).nullable(),
  newStatus: z.enum(LEAD_STATUSES).nullable(),
});

export type LeadEventPayloadValidationResult =
  | { ok: true; value: LeadEventPayload }
  | { ok: false; reason: string };

function sanitizeReasonSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9_.:-]/g, "?").slice(0, 40) || "?";
}

/**
 * Validates a stored outbox payload against the outbound contract. Returns a
 * short, secret-free reason so the dispatcher can quarantine legacy events
 * without exposing payload contents in logs or the UI.
 */
export function validateLeadEventPayload(payload: unknown): LeadEventPayloadValidationResult {
  const parsed = leadEventPayloadSchema.safeParse(payload);

  if (parsed.success) {
    return { ok: true, value: parsed.data };
  }

  const issue = parsed.error.issues[0];

  if (!issue) {
    return { ok: false, reason: "invalid_payload" };
  }

  if (issue.code === "unrecognized_keys") {
    const key = issue.keys[0] ?? "?";

    return { ok: false, reason: `unknown_key: ${sanitizeReasonSegment(key)}` };
  }

  const path = issue.path.length > 0 ? issue.path.join(".") : "payload";

  return { ok: false, reason: `invalid_field: ${sanitizeReasonSegment(path)}` };
}
