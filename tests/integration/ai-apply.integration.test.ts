// Must stay first: it refuses an unsafe target before Prisma is imported.
import "./helpers/enforce-test-database";
import { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/database/prisma";
import type { SessionUser } from "@/lib/auth/session";
import { AIService } from "@/services/ai.service";
import { getLead } from "@/services/lead.service";
import {
  cleanupFixtureScope,
  createFixtureScope,
  purgeStaleFixtures,
  registerFixtureWorkspace,
  type FixtureScope,
} from "../helpers/test-fixtures";

/**
 * Real PostgreSQL checks for `AIService.applyAnalysis`.
 *
 * The mocked suite in `ai.integration.test.ts` cannot prove that Lead and
 * ActivityLog really commit atomically. These tests run against the isolated
 * test cluster and verify persisted JSON, explicit null clearing, partial
 * updates and transaction rollback on a failed ActivityLog insert.
 */

const TRIGGER_NAME = "ai_apply_test_reject_activitylog";
const FUNCTION_NAME = "ai_apply_test_reject_activitylog_fn";

const suffix = randomUUID();

let scope: FixtureScope;
let workspaceAId = "";
let workspaceBId = "";
let adminAId = "";
let adminBId = "";
let userA: SessionUser;

beforeAll(async () => {
  await purgeStaleFixtures(["AI Apply Integration", "ai-apply-integration-"]);
  scope = await createFixtureScope("ai-apply");

  try {
    const workspaceA = await prisma.workspace.create({
      data: { name: `AI Apply Integration A ${suffix}`, slug: `ai-apply-integration-a-${suffix}` },
    });
    registerFixtureWorkspace(scope, workspaceA.id);
    const workspaceB = await prisma.workspace.create({
      data: { name: `AI Apply Integration B ${suffix}`, slug: `ai-apply-integration-b-${suffix}` },
    });
    registerFixtureWorkspace(scope, workspaceB.id);
    workspaceAId = workspaceA.id;
    workspaceBId = workspaceB.id;

    const adminA = await prisma.user.create({
      data: {
        workspaceId: workspaceAId,
        name: "AI Apply Admin A",
        email: `ai-apply-a-${suffix}@example.test`,
        passwordHash: "not-used-in-this-test",
        role: "ADMIN",
      },
    });
    const adminB = await prisma.user.create({
      data: {
        workspaceId: workspaceBId,
        name: "AI Apply Admin B",
        email: `ai-apply-b-${suffix}@example.test`,
        passwordHash: "not-used-in-this-test",
        role: "ADMIN",
      },
    });
    adminAId = adminA.id;
    adminBId = adminB.id;

    userA = {
      id: adminA.id,
      name: adminA.name,
      email: adminA.email,
      role: "ADMIN",
      workspaceId: workspaceAId,
      workspaceName: workspaceA.name,
    };
  } catch (error) {
    await cleanupFixtureScope(scope);
    throw error;
  }
});

afterAll(async () => {
  await dropFailingActivityLogTrigger();
  await cleanupFixtureScope(scope);
});

function makeService(): AIService {
  return new AIService();
}

async function createLead(
  workspaceId: string,
  userId: string,
  scoreBreakdown?: Prisma.InputJsonValue,
): Promise<{ id: string }> {
  return prisma.lead.create({
    data: {
      workspaceId,
      title: `AI apply lead ${randomUUID()}`,
      message: "Текст заявки для integration-теста",
      createdById: userId,
      updatedById: userId,
      ...(scoreBreakdown !== undefined ? { scoreBreakdown } : {}),
    },
    select: { id: true },
  });
}

/**
 * Forces the ActivityLog insert inside `applyAnalysis` to fail.
 *
 * A trigger is used instead of a mock because the point of this suite is the
 * real transaction: the Lead update must be rolled back when the second
 * statement of the same transaction fails.
 */
async function installFailingActivityLogTrigger(entityId: string): Promise<void> {
  if (!/^[0-9a-f-]{36}$/i.test(entityId)) {
    throw new Error("Unexpected lead id; refusing to build the test trigger.");
  }

  await prisma.$executeRawUnsafe(`
    CREATE OR REPLACE FUNCTION "${FUNCTION_NAME}"() RETURNS trigger
    LANGUAGE plpgsql AS $function$
    BEGIN
      IF NEW."entityId" = '${entityId}' AND NEW."action" = 'lead.ai.applied' THEN
        RAISE EXCEPTION 'forced ActivityLog failure';
      END IF;
      RETURN NEW;
    END;
    $function$
  `);

  await prisma.$executeRawUnsafe(`
    DROP TRIGGER IF EXISTS "${TRIGGER_NAME}" ON "ActivityLog"
  `);
  await prisma.$executeRawUnsafe(`
    CREATE TRIGGER "${TRIGGER_NAME}"
    BEFORE INSERT ON "ActivityLog"
    FOR EACH ROW EXECUTE FUNCTION "${FUNCTION_NAME}"()
  `);
}

async function dropFailingActivityLogTrigger(): Promise<void> {
  await prisma.$executeRawUnsafe(`
    DROP TRIGGER IF EXISTS "${TRIGGER_NAME}" ON "ActivityLog"
  `);
  await prisma.$executeRawUnsafe(`
    DROP FUNCTION IF EXISTS "${FUNCTION_NAME}"()
  `);
}

async function lastAppliedLog(leadId: string) {
  return prisma.activityLog.findFirst({
    where: {
      workspaceId: workspaceAId,
      entityId: leadId,
      action: "lead.ai.applied",
    },
    orderBy: { createdAt: "desc" },
  });
}

describe("AIService.applyAnalysis on a real database", () => {
  it("persists scoreBreakdown and writes an ActivityLog with the metadata flag", async () => {
    const lead = await createLead(workspaceAId, adminAId);
    const scoreBreakdown = { relevance: 80, urgency: 60 };

    await makeService().applyAnalysis(lead.id, { scoreBreakdown, leadScore: 75 }, userA);

    const stored = await prisma.lead.findUnique({
      where: { id: lead.id },
      select: { scoreBreakdown: true, leadScore: true },
    });
    expect(stored?.scoreBreakdown).toEqual(scoreBreakdown);
    expect(stored?.leadScore).toBe(75);

    const log = await lastAppliedLog(lead.id);
    expect(log).not.toBeNull();
    expect(log?.metadata).toMatchObject({ scoreBreakdown: true, leadScore: true });
  });

  it("rolls back the Lead update when the ActivityLog insert fails", async () => {
    const existing = { relevance: 40, urgency: 25 };
    const lead = await createLead(workspaceAId, adminAId, existing);
    const logsBefore = await prisma.activityLog.count({
      where: { entityId: lead.id, action: "lead.ai.applied" },
    });

    await installFailingActivityLogTrigger(lead.id);

    try {
      const error = await makeService()
        .applyAnalysis(lead.id, { scoreBreakdown: { relevance: 99 } }, userA)
        .then(
          () => null,
          (failure: unknown) => failure,
        );

      expect(error).toBeInstanceOf(Error);
      expect(String(error)).toMatch(/forced ActivityLog failure/);

      const stored = await prisma.lead.findUnique({
        where: { id: lead.id },
        select: { scoreBreakdown: true },
      });
      expect(stored?.scoreBreakdown).toEqual(existing);

      const logsAfter = await prisma.activityLog.count({
        where: { entityId: lead.id, action: "lead.ai.applied" },
      });
      expect(logsAfter).toBe(logsBefore);
    } finally {
      await dropFailingActivityLogTrigger();
    }
  });

  it("clears the column with SQL NULL when scoreBreakdown is explicitly null", async () => {
    const lead = await createLead(workspaceAId, adminAId, { relevance: 10 });

    await makeService().applyAnalysis(lead.id, { scoreBreakdown: null }, userA);

    const stored = await prisma.lead.findUnique({
      where: { id: lead.id },
      select: { scoreBreakdown: true },
    });
    expect(stored?.scoreBreakdown).toBeNull();

    const log = await lastAppliedLog(lead.id);
    expect(log?.metadata).toMatchObject({ scoreBreakdown: true });
  });

  it("keeps the stored value when scoreBreakdown is omitted", async () => {
    const existing = { relevance: 70, urgency: 50 };
    const lead = await createLead(workspaceAId, adminAId, existing);

    await makeService().applyAnalysis(lead.id, { summary: "Обновлённое резюме" }, userA);

    const stored = await prisma.lead.findUnique({
      where: { id: lead.id },
      select: { scoreBreakdown: true, summary: true },
    });
    expect(stored?.scoreBreakdown).toEqual(existing);
    expect(stored?.summary).toBe("Обновлённое резюме");
  });

  it("does not update a lead from another workspace", async () => {
    const foreignLead = await createLead(workspaceBId, adminBId, { relevance: 5 });

    await expect(
      makeService().applyAnalysis(foreignLead.id, { scoreBreakdown: { relevance: 90 } }, userA),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    const stored = await prisma.lead.findUnique({
      where: { id: foreignLead.id },
      select: { scoreBreakdown: true },
    });
    expect(stored?.scoreBreakdown).toEqual({ relevance: 5 });

    const logs = await prisma.activityLog.count({
      where: { entityId: foreignLead.id, action: "lead.ai.applied" },
    });
    expect(logs).toBe(0);
  });
});

type LeadAnalysesRow = {
  analyses: Array<Record<string, unknown>>;
};

/**
 * D-011: AI analysis detail is stored but never served. These checks use real
 * rows so they also prove the read-time projections rather than only a mocked
 * Prisma select.
 */
describe("AI analysis exposure contract on a real database", () => {
  it("returns metadata only from getLead while resultJson stays stored", async () => {
    const lead = await createLead(workspaceAId, adminAId);
    const contactName = `Иван Петров ${suffix}`;
    const contactEmail = `ivan-petrov-${suffix}@example.test`;
    const contactPhone = `+7999${suffix.replace(/\D/g, "").slice(0, 7).padEnd(7, "0")}`;
    const draftReplyMarker = `draft-reply-marker-${suffix}`;
    const resultJson = {
      contacts: [{ name: contactName, email: contactEmail, phone: contactPhone }],
      draftReply: `Здравствуйте! ${draftReplyMarker}`,
    };

    const analysis = await prisma.aIAnalysis.create({
      data: {
        leadId: lead.id,
        provider: "openai",
        model: "gpt-test",
        status: "SUCCESS",
        promptHash: `prompt-hash-${suffix}`,
        resultJson: resultJson as Prisma.InputJsonValue,
      },
      select: { id: true },
    });

    const detail = (await getLead(userA, lead.id)) as unknown as LeadAnalysesRow | null;
    expect(detail).not.toBeNull();

    const latest = detail?.analyses[0];
    expect(latest).toMatchObject({
      id: analysis.id,
      status: "SUCCESS",
      provider: "openai",
      model: "gpt-test",
    });
    expect(latest).not.toHaveProperty("resultJson");
    // The full AI output must not be reachable anywhere in the lead payload:
    // check every unique marker of the stored result, not just draftReply.
    const serializedDetail = JSON.stringify(detail);
    for (const marker of [contactName, contactEmail, contactPhone, draftReplyMarker]) {
      expect(serializedDetail).not.toContain(marker);
    }

    const stored = await prisma.aIAnalysis.findUnique({
      where: { id: analysis.id },
      select: { resultJson: true },
    });
    expect(stored?.resultJson).toEqual(resultJson);

    const history = await makeService().getHistory(userA, { leadId: lead.id, limit: 100 });
    const historyItem = history.items.find((item) => item.id === analysis.id);
    expect(historyItem).toBeDefined();
    expect(historyItem).not.toHaveProperty("resultJson");
  });
});
