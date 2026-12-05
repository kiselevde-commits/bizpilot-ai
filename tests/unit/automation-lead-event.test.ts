import { describe, expect, it } from "vitest";
import {
  LEAD_CREATED_EVENT_TYPE,
  LEAD_STATUS_CHANGED_EVENT_TYPE,
  LEAD_UPDATED_EVENT_TYPE,
  buildLeadCreatedIdempotencyKey,
  buildLeadEventPayload,
  buildLeadStatusChangedIdempotencyKey,
  buildLeadUpdatedIdempotencyKey,
  shouldEmitLeadEvents,
  validateLeadEventPayload,
  type BuildLeadEventPayloadInput,
} from "@/lib/automation/lead-event";

const baseLead = {
  title: "Нужна автоматизация продаж",
  status: "NEW",
  priority: "HIGH",
  category: "business_automation",
};

const validPayload = {
  lead: {
    title: "Нужна автоматизация продаж",
    status: "NEW",
    priority: "HIGH",
    category: "business_automation",
  },
  url: "https://crm.example.com/leads/lead-1",
  oldStatus: null,
  newStatus: null,
};

function buildInput(
  overrides: Partial<BuildLeadEventPayloadInput> = {},
): BuildLeadEventPayloadInput {
  return {
    lead: baseLead,
    leadId: "lead-1",
    oldStatus: null,
    newStatus: null,
    appBaseUrl: "https://crm.example.com/",
    ...overrides,
  };
}

describe("lead event payload", () => {
  it("builds only the contracted payload fields without the legacy data wrapper", () => {
    const payload = buildLeadEventPayload(
      buildInput({
        oldStatus: "NEW",
        newStatus: "QUALIFIED",
      }),
    );

    expect(payload).toEqual({
      lead: {
        title: "Нужна автоматизация продаж",
        status: "NEW",
        priority: "HIGH",
        category: "business_automation",
      },
      url: "https://crm.example.com/leads/lead-1",
      oldStatus: "NEW",
      newStatus: "QUALIFIED",
    });
    expect(Object.keys(payload).sort()).toEqual(
      ["lead", "newStatus", "oldStatus", "url"].sort(),
    );
    expect(payload).not.toHaveProperty("data");
    expect(payload).not.toHaveProperty("workspaceId");
    expect(payload).not.toHaveProperty("actor");
    expect(payload).not.toHaveProperty("changedFields");
    expect(payload.lead).not.toHaveProperty("id");
    expect(payload.lead).not.toHaveProperty("leadScore");
    expect(payload.lead).not.toHaveProperty("summary");
  });

  it("keeps oldStatus and newStatus null for non-status events", () => {
    const payload = buildLeadEventPayload(buildInput());

    expect(payload.oldStatus).toBeNull();
    expect(payload.newStatus).toBeNull();
  });

  it("maps a missing category to the designated other value", () => {
    const payload = buildLeadEventPayload(
      buildInput({ lead: { ...baseLead, category: null } }),
    );

    expect(payload.lead.category).toBe("other");
  });

  it("builds a public link or omits it for a missing or invalid base url", () => {
    expect(buildLeadEventPayload(buildInput()).url).toBe(
      "https://crm.example.com/leads/lead-1",
    );

    for (const appBaseUrl of [null, "", "not-a-url", "ftp://example.com"]) {
      expect(buildLeadEventPayload(buildInput({ appBaseUrl })).url).toBeNull();
    }
  });

  it("truncates the title to the schema limit", () => {
    const payload = buildLeadEventPayload(
      buildInput({ lead: { ...baseLead, title: "x".repeat(300) } }),
    );

    expect(payload.lead.title).toHaveLength(255);
  });

  it("never serializes the lead message or contact data", () => {
    const leadWithPii = {
      ...baseLead,
      message: "Секретный текст заявки",
      email: "client@example.com",
      phone: "+7 999 123-45-67",
      contactName: "Иван",
    } as unknown as BuildLeadEventPayloadInput["lead"];

    const serialized = JSON.stringify(
      buildLeadEventPayload(buildInput({ lead: leadWithPii })),
    );

    expect(serialized).not.toContain("Секретный текст");
    expect(serialized).not.toContain("client@example.com");
    expect(serialized).not.toContain("+7 999");
    expect(serialized).not.toContain("Иван");
  });
});

describe("validateLeadEventPayload", () => {
  it("accepts the target payload shape", () => {
    const result = validateLeadEventPayload(validPayload);

    expect(result).toEqual({ ok: true, value: validPayload });
    expect(validateLeadEventPayload({
      ...validPayload,
      oldStatus: "NEW",
      newStatus: "QUALIFIED",
    }).ok).toBe(true);
  });

  it("accepts a null url and an empty url as null", () => {
    expect(validateLeadEventPayload({ ...validPayload, url: null }).ok).toBe(true);
    const empty = validateLeadEventPayload({ ...validPayload, url: "" });

    expect(empty).toEqual({ ok: true, value: { ...validPayload, url: null } });
  });

  it("rejects every forbidden field that used to leak into the payload", () => {
    const forbidden = [
      { workspaceId: "ws-1" },
      { actor: { id: "user-1", name: "Анна" } },
      { changedFields: ["status"] },
      { summary: "Резюме" },
      { priority: "HIGH" },
      { title: "Верхнеуровневый заголовок" },
      { message: "Текст обращения" },
      { email: "client@example.com" },
      { phone: "+7 999 123-45-67" },
      { data: { title: "Old shape" } },
    ];

    for (const extra of forbidden) {
      const result = validateLeadEventPayload({ ...validPayload, ...extra });

      expect(result.ok, JSON.stringify(extra)).toBe(false);
    }

    const actor = validateLeadEventPayload({ ...validPayload, actor: { id: "u" } });
    expect(actor.ok).toBe(false);
    if (!actor.ok) {
      expect(actor.reason).toContain("unknown_key: actor");
    }
  });

  it("rejects forbidden fields nested inside lead", () => {
    for (const extra of [
      { id: "lead-1" },
      { leadScore: 82 },
      { summary: "Резюме" },
      { message: "Текст" },
    ]) {
      const result = validateLeadEventPayload({
        ...validPayload,
        lead: { ...validPayload.lead, ...extra },
      });

      expect(result.ok, JSON.stringify(extra)).toBe(false);
    }
  });

  it("rejects an unknown top-level key", () => {
    const result = validateLeadEventPayload({ ...validPayload, extra: true });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toContain("unknown_key: extra");
    }
  });

  it("rejects invalid enum values, a null category and a missing lead", () => {
    const invalidStatus = validateLeadEventPayload({
      ...validPayload,
      lead: { ...validPayload.lead, status: "CONTACTED" },
    });
    const nullCategory = validateLeadEventPayload({
      ...validPayload,
      lead: { ...validPayload.lead, category: null },
    });
    const noLead = validateLeadEventPayload({
      url: null,
      oldStatus: null,
      newStatus: null,
    });

    expect(invalidStatus.ok).toBe(false);
    expect(nullCategory.ok).toBe(false);
    expect(noLead.ok).toBe(false);
  });

  it("rejects a non-url url value", () => {
    const result = validateLeadEventPayload({ ...validPayload, url: "not-a-url" });

    expect(result.ok).toBe(false);
  });
});

describe("lead event idempotency keys", () => {
  it("builds a stable lead.created key that is unique per lead", () => {
    const key = buildLeadCreatedIdempotencyKey("lead-1");

    expect(LEAD_CREATED_EVENT_TYPE).toBe("lead.created");
    expect(key).toBe("lead.created:lead-1");
    expect(buildLeadCreatedIdempotencyKey("lead-1")).toBe(key);
    expect(buildLeadCreatedIdempotencyKey("lead-2")).not.toBe(key);
  });

  it("injects the unique segment into lead.updated and lead.status_changed keys", () => {
    expect(LEAD_UPDATED_EVENT_TYPE).toBe("lead.updated");
    expect(LEAD_STATUS_CHANGED_EVENT_TYPE).toBe("lead.status_changed");

    expect(buildLeadUpdatedIdempotencyKey("lead-1", "attempt-1")).toBe(
      "lead.updated:lead-1:attempt-1",
    );
    expect(buildLeadUpdatedIdempotencyKey("lead-1", "attempt-2")).not.toBe(
      buildLeadUpdatedIdempotencyKey("lead-1", "attempt-1"),
    );
    expect(buildLeadStatusChangedIdempotencyKey("lead-1", "attempt-1")).toBe(
      "lead.status_changed:lead-1:attempt-1",
    );
  });

  it("rejects a missing unique segment for both keys", () => {
    for (const unique of ["", "   "]) {
      expect(() => buildLeadUpdatedIdempotencyKey("lead-1", unique)).toThrow(
        "unique key segment is required",
      );
      expect(() => buildLeadStatusChangedIdempotencyKey("lead-1", unique)).toThrow(
        "unique key segment is required",
      );
    }
  });
});

describe("shouldEmitLeadEvents gate", () => {
  it("emits events only when ENABLE_N8N_INTEGRATION is true", () => {
    expect(shouldEmitLeadEvents({ ENABLE_N8N_INTEGRATION: "true" })).toBe(true);
    expect(shouldEmitLeadEvents({ ENABLE_N8N_INTEGRATION: "false" })).toBe(false);
    expect(shouldEmitLeadEvents({})).toBe(false);
    expect(shouldEmitLeadEvents({ ENABLE_N8N_INTEGRATION: " true " })).toBe(true);
  });
});
