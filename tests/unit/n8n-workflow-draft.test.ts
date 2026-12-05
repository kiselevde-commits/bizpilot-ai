import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

type WorkflowNode = {
  name: string;
  type: string;
  parameters?: Record<string, unknown>;
  credentials?: Record<string, unknown>;
};

type Workflow = {
  name: string;
  active: boolean;
  nodes: WorkflowNode[];
  connections: Record<
    string,
    { main?: Array<Array<{ node: string; type: string; index: number }>> }
  >;
};

const SECRET = "workflow-test-secret";
const nodeRequire = createRequire(import.meta.url);

function loadWorkflow(): Workflow {
  const path = resolve(process.cwd(), "n8n/workflows/lead_created_notification.json");

  return JSON.parse(readFileSync(path, "utf8")) as Workflow;
}

const workflow = loadWorkflow();

function nodeCode(name: string, field: "jsCode" | "text"): string {
  const node = workflow.nodes.find((candidate) => candidate.name === name);

  return String(node?.parameters?.[field] ?? "");
}

function validBody(overrides: Record<string, unknown> = {}) {
  return {
    eventId: "event-1",
    eventType: "lead.created",
    idempotencyKey: "lead.created:lead-1",
    occurredAt: "2026-01-01T12:00:00.000Z",
    lead: {
      title: "Test lead",
      status: "NEW",
      priority: "HIGH",
      category: "business_automation",
    },
    url: "https://crm.example.com/leads/lead-1",
    oldStatus: null,
    newStatus: null,
    ...overrides,
  };
}

/** Executes the Verify signature jsCode with a correctly signed raw body. */
function runVerify(
  body: unknown,
  options: { secret?: string; rawBody?: string } = {},
): Array<{ json: Record<string, unknown> }> {
  const crypto = nodeRequire("node:crypto") as typeof import("node:crypto");
  const timestamp = String(Math.floor(Date.now() / 1000));
  const secret = options.secret ?? SECRET;
  const rawBody = options.rawBody ?? JSON.stringify(body);
  const signature = crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody}`)
    .digest("hex");

  const run = new Function("items", "$env", "require", nodeCode("Verify signature", "jsCode"));

  return run(
    [
      {
        json: {
          headers: {
            "x-bizpilot-signature": signature,
            "x-bizpilot-timestamp": timestamp,
          },
          body: rawBody,
        },
      },
    ],
    { N8N_WEBHOOK_SECRET: secret },
    nodeRequire,
  ) as Array<{ json: Record<string, unknown> }>;
}

describe("n8n workflow draft", () => {
  const names = new Set(workflow.nodes.map((node) => node.name));

  it("is explicitly marked as a draft and inactive", () => {
    expect(workflow.name).toContain("DRAFT");
    expect(workflow.active).toBe(false);
    expect(workflow.nodes.some((node) => node.name === "DRAFT README")).toBe(true);
  });

  it("contains the required automation nodes", () => {
    for (const required of [
      "Webhook",
      "Verify signature",
      "Claim idempotency",
      "Lookup dedupe state",
      "Reclaim failed",
      "Send Telegram",
      "Mark SENT",
      "Record failure",
      "Post callback",
    ]) {
      expect(names.has(required)).toBe(true);
    }
  });

  it("references only existing nodes in connections", () => {
    for (const [source, outputs] of Object.entries(workflow.connections)) {
      expect(names.has(source)).toBe(true);

      for (const branch of outputs.main ?? []) {
        for (const target of branch) {
          expect(names.has(target.node)).toBe(true);
        }
      }
    }
  });

  it("uses atomic INSERT ... ON CONFLICT DO NOTHING and FAILED-only reclaim", () => {
    const claim = workflow.nodes.find((node) => node.name === "Claim idempotency");
    const reclaim = workflow.nodes.find((node) => node.name === "Reclaim failed");
    const claimQuery = String(claim?.parameters?.query ?? "");
    const reclaimQuery = String(reclaim?.parameters?.query ?? "");

    expect(claimQuery).toContain("ON CONFLICT (idempotency_key) DO NOTHING");
    expect(claimQuery).toContain("RETURNING idempotency_key");
    expect(reclaimQuery).toContain("status = 'FAILED'");
    expect(reclaimQuery).toContain("RETURNING idempotency_key");
  });

  it("keeps secrets out of the workflow JSON", () => {
    const serialized = JSON.stringify(workflow);

    expect(serialized).not.toMatch(/bot\d+:[A-Za-z0-9_-]+/);
    expect(serialized).not.toMatch(/postgres(?:ql)?:\/\/[^"\\s]+/);
    expect(serialized).not.toContain("AI_API_KEY=");
    expect(serialized).not.toContain("TELEGRAM_BOT_TOKEN=");
    expect(serialized).not.toContain("N8N_WEBHOOK_SECRET=");
    expect(serialized).not.toContain("N8N_CALLBACK_SECRET=");
  });

  it("signs callbacks from the exact JSON string", () => {
    const callback = workflow.nodes.find((node) => node.name === "Post callback");
    const code = String(callback?.parameters?.jsCode ?? "");

    expect(code).toContain("createHmac('sha256'");
    expect(code).toContain("timestamp + '.' + body");
    expect(code).toContain("N8N_CALLBACK_SECRET");
    expect(code).toContain("baseUrl + '/api/webhooks/n8n'");
  });

  describe("Verify signature payload contract", () => {
    it("accepts lead.created, lead.updated and lead.status_changed", () => {
      const created = runVerify(validBody())[0]!.json;
      const updated = runVerify(validBody({ eventType: "lead.updated" }))[0]!.json;
      const statusChanged = runVerify(
        validBody({
          eventType: "lead.status_changed",
          oldStatus: "NEW",
          newStatus: "QUALIFIED",
        }),
      )[0]!.json;

      expect(created).toEqual({
        eventId: "event-1",
        eventType: "lead.created",
        idempotencyKey: "lead.created:lead-1",
        occurredAt: "2026-01-01T12:00:00.000Z",
        lead: {
          title: "Test lead",
          status: "NEW",
          priority: "HIGH",
          category: "business_automation",
        },
        url: "https://crm.example.com/leads/lead-1",
        oldStatus: null,
        newStatus: null,
      });
      expect(updated.eventType).toBe("lead.updated");
      expect(statusChanged.oldStatus).toBe("NEW");
      expect(statusChanged.newStatus).toBe("QUALIFIED");
    });

    it("rejects unsupported event types", () => {
      expect(() => runVerify(validBody({ eventType: "lead.deleted" }))).toThrow(
        "UNSUPPORTED_EVENT",
      );
    });

    it("rejects the legacy data wrapper and any unknown top-level key", () => {
      expect(() => runVerify(validBody({ data: { title: "Old" } }))).toThrow(
        "INVALID_PAYLOAD:unknown_key:data",
      );
      expect(() => runVerify(validBody({ summary: "Summary" }))).toThrow(
        "INVALID_PAYLOAD:unknown_key:summary",
      );
      expect(() => runVerify(validBody({ actor: { name: "Anna" } }))).toThrow(
        "INVALID_PAYLOAD:unknown_key:actor",
      );
    });

    it("rejects private fields nested in lead", () => {
      const lead = validBody().lead as Record<string, unknown>;

      expect(() =>
        runVerify(validBody({ lead: { ...lead, message: "Text" } })),
      ).toThrow("INVALID_PAYLOAD:unknown_lead_key:message");
      expect(() =>
        runVerify(validBody({ lead: { ...lead, email: "a@example.com" } })),
      ).toThrow("INVALID_PAYLOAD:unknown_lead_key:email");
      expect(() =>
        runVerify(validBody({ lead: { ...lead, phone: "+7" } })),
      ).toThrow("INVALID_PAYLOAD:unknown_lead_key:phone");
    });

    it("requires the contracted lead fields and valid enums", () => {
      const lead = validBody().lead as Record<string, unknown>;

      expect(() =>
        runVerify(validBody({ lead: { ...lead, category: null } })),
      ).toThrow("INVALID_PAYLOAD:lead.category");
      expect(() =>
        runVerify(validBody({ lead: { ...lead, status: "CONTACTED" } })),
      ).toThrow("INVALID_PAYLOAD:lead.status");
      expect(() => runVerify(validBody({ oldStatus: "NEW" }))).toThrow(
        "INVALID_PAYLOAD:unexpected_status_transition",
      );
    });

    it("does not forward the raw input object downstream", () => {
      const code = nodeCode("Verify signature", "jsCode");

      expect(code).not.toContain("...envelope");
      expect(code).not.toContain("payload:");
      expect(code).not.toContain("rawBody,");
    });
  });

  it("sends only allowlisted fields to Telegram without parse_mode", () => {
    const telegram = workflow.nodes.find((node) => node.name === "Send Telegram");
    const text = String(telegram?.parameters?.text ?? "");
    const parameters = telegram?.parameters ?? {};

    for (const field of ["lead.title", "lead.status", "lead.priority", "lead.category", "url", "oldStatus", "newStatus"]) {
      expect(text).toContain(field);
    }

    for (const forbidden of [
      "summary",
      "message",
      "email",
      "phone",
      "actor",
      "workspaceId",
      "payload.data",
      "parse_mode",
    ]) {
      expect(text).not.toContain(forbidden);
    }

    expect(parameters).not.toHaveProperty("parse_mode");
    expect(JSON.stringify(workflow)).not.toContain("payload.data");
  });
});
