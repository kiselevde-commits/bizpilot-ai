// Must stay first: it refuses an unsafe target before Prisma is imported.
import "./helpers/enforce-test-database";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Role } from "@prisma/client";
import type { SessionUser } from "@/lib/auth/session";
import { MAX_EVENT_AGE_MS } from "@/lib/integrations/retry";

vi.mock("@/lib/auth/session", () => ({
  requireUser: vi.fn(),
  requireRole: vi.fn(),
  getCurrentUser: vi.fn(),
}));

import { prisma } from "@/lib/database/prisma";
import { requireUser, requireRole } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { resetRateLimitStore } from "@/lib/security/rate-limit";
import {
  DELETE_ROLES,
} from "@/lib/auth/roles";
import {
  cleanupFixtureScope,
  createFixtureScope,
  ensureLiveTestDatabase,
  purgeStaleFixtures,
  registerFixtureWorkspace,
  type FixtureScope,
} from "../helpers/test-fixtures";

import { GET as companiesGet } from "@/app/api/companies/route";
import {
  DELETE as companyDelete,
  GET as companyGet,
  PATCH as companyPatch,
} from "@/app/api/companies/[id]/route";
import { GET as contactsGet, POST as contactsPost } from "@/app/api/contacts/route";
import {
  DELETE as contactDelete,
  GET as contactGet,
  PATCH as contactPatch,
} from "@/app/api/contacts/[id]/route";
import { GET as leadsGet, POST as leadsPost } from "@/app/api/leads/route";
import {
  DELETE as leadDelete,
  GET as leadGet,
  PATCH as leadPatch,
} from "@/app/api/leads/[id]/route";
import { GET as tasksGet, POST as tasksPost } from "@/app/api/tasks/route";
import {
  DELETE as taskDelete,
  GET as taskGet,
  PATCH as taskPatch,
} from "@/app/api/tasks/[id]/route";
import { GET as proposalsGet, POST as proposalsPost } from "@/app/api/proposals/route";
import {
  GET as proposalGet,
  PATCH as proposalPatch,
} from "@/app/api/proposals/[id]/route";
import { POST as proposalAccept } from "@/app/api/proposals/[id]/accept/route";
import { POST as proposalDecline } from "@/app/api/proposals/[id]/decline/route";
import { POST as proposalExpire } from "@/app/api/proposals/[id]/expire/route";
import { POST as proposalIssue } from "@/app/api/proposals/[id]/issue/route";
import { POST as proposalRevisions } from "@/app/api/proposals/[id]/revisions/route";
import { GET as ordersGet, POST as ordersPost } from "@/app/api/orders/route";
import { GET as orderGet, PATCH as orderPatch } from "@/app/api/orders/[id]/route";
import { GET as automationEventsGet } from "@/app/api/automation/events/route";
import { POST as automationRetry } from "@/app/api/automation/events/[id]/retry/route";
import { GET as automationStatusGet } from "@/app/api/automation/status/route";
import { getDashboardData } from "@/services/dashboard.service";
import { listActivityLogs } from "@/services/activity.service";

/**
 * HTTP-level role matrix and cross-workspace isolation for the commercial core.
 *
 * Every assertion goes through the real exported Route Handler of the Next
 * App Router (`NextRequest` in, `Response` out) with the session mocked, so the
 * route-level guards (requireRole, origin, content-type, rate limit, NOT_FOUND
 * mapping) are exercised as deployed instead of being bypassed by calling the
 * service layer directly.
 *
 * The table below is the enforced contract, not an aspiration:
 *   - GET/POST/PATCH of companies/contacts/leads/tasks are open to every role
 *     of the session workspace;
 *   - only DELETE requires DELETE_ROLES (ADMIN/MANAGER), OPERATOR gets 403;
 *   - orders require ORDER_MANAGE_ROLES on route level (OPERATOR 403);
 *   - proposals need no route-level role; role gating lives in the service
 *     (accept/decline/expire require COMMERCIAL_ACCEPT_ROLES), while
 *     issue/revisions have no role gate at all — recorded as such;
 *   - automation events/status require AUTOMATION_ROLES inside the service.
 *
 * The dominant invariant is independence of the two workspaces: no role of A
 * may read, list, create against, update, delete or re-assign a foreign row,
 * and a rejected foreign call must leave B byte-for-byte unchanged.
 */

const suffix = randomUUID();
const prefix = `HRM_${suffix}`;

const APP_ORIGIN = "http://localhost:3000";

const secrets = {
  companyB: `SECRET_COMPANY_B_${suffix}`,
  contactB: `SECRET_CONTACT_B_${suffix}`,
  contactBEmail: `secret-contact-b-${suffix}@example.test`,
  leadB: `SECRET_LEAD_B_${suffix}`,
  taskB: `SECRET_TASK_B_${suffix}`,
  proposalB: `SECRET_PROPOSAL_B_${suffix}`,
  orderB: `SECRET_ORDER_B_${suffix}`,
  projectB: `SECRET_EVENT_B_${suffix}`,
  userBName: `Secret User B ${suffix}`,
};

type RoleName = "ADMIN" | "MANAGER" | "OPERATOR";
const ROLES: readonly RoleName[] = ["ADMIN", "MANAGER", "OPERATOR"];

type WorkspaceFixture = {
  workspaceId: string;
  workspaceName: string;
  companyId: string;
  contactId: string;
  leadId: string;
  taskId: string;
  /** Proposal in DRAFT with a parseable draft revision — used for mutations. */
  draftProposalId: string;
  draftRevisionId: string;
  draftRevisionUpdatedAt: Date;
  /** Proposal in ISSUED state — used for accept/decline/expire attempts. */
  issuedProposalId: string;
  issuedRevisionId: string;
  orderId: string;
  automationEventId: string;
  users: Record<RoleName, SessionUser>;
  userIds: Record<RoleName, string>;
};

let scope: FixtureScope;
let fxA: WorkspaceFixture;
let fxB: WorkspaceFixture;

// ---------------------------------------------------------------------------
// request helpers
// ---------------------------------------------------------------------------

function jsonRequest(
  url: string,
  method: string,
  body: unknown,
  origin: string | null = APP_ORIGIN,
): NextRequest {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (origin) headers.origin = origin;

  return new NextRequest(`${APP_ORIGIN}${url}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function bareRequest(url: string, method: string): NextRequest {
  return new NextRequest(`${APP_ORIGIN}${url}`, { method });
}

function params(id: string): { params: Promise<{ id: string }> } {
  return { params: Promise.resolve({ id }) };
}


/**
 * Calls the retry Route Handler with the exact context shape the router passes.
 * The cast keeps TypeScript on the route signature instead of the service
 * function of the same name, which takes a different argument list.
 */
async function callRetryRoute(
  eventId: string,
  options: { origin?: string | null } = {},
): Promise<Response> {
  const handler = automationRetry as unknown as (
    request: NextRequest,
    context: { params: Promise<{ id: string }> },
  ) => Promise<Response>;
  const origin = options.origin === undefined ? APP_ORIGIN : options.origin;
  const request = jsonRequest(
    `/api/automation/events/${eventId}/retry`,
    "POST",
    undefined,
    origin,
  );
  const context = { params: Promise.resolve({ id: eventId }) };

  return handler(request, context);
}

/** The subset of the retry response that this suite asserts on. */
type RetrySuccessBody = {
  success: boolean;
  data: {
    event: {
      id: string;
      status: string;
      attempts: number;
      idempotencyKey: string;
      lastError: string | null;
    } | null;
    dispatched: boolean;
  };
  error: null;
};

async function readRetryBody(response: Response): Promise<RetrySuccessBody> {
  return (await response.json()) as RetrySuccessBody;
}

/** Retry log rows currently stored for one automation event. */
function countRetryLogs(eventId: string): Promise<number> {
  return prisma.activityLog.count({
    where: {
      workspaceId: fxA.workspaceId,
      entityType: "automation",
      entityId: eventId,
      action: "automation.retry_requested",
    },
  });
}
async function readJson(response: Response): Promise<{
  success: boolean;
  data: unknown;
  error: { code?: string; message?: string } | null;
}> {
  return (await response.json()) as {
    success: boolean;
    data: unknown;
    error: { code?: string; message?: string } | null;
  };
}

function expectStatus(response: Response, status: number, label: string): void {
  expect(response.status, `${label}: expected HTTP ${status}`).toBe(status);
}

/** Expected HTTP status for each accepted business error code. */
const STATUS_BY_CODE = {
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  UNAUTHORIZED: 401,
  RATE_LIMITED: 429,
} as const satisfies Record<
  "FORBIDDEN" | "NOT_FOUND" | "CONFLICT" | "UNAUTHORIZED" | "RATE_LIMITED",
  number
>;

type DeniedCode = keyof typeof STATUS_BY_CODE;

/** Error codes that mean "the row is not available in this workspace". */
const NOT_AVAILABLE_CODES = ["NOT_FOUND"] as const satisfies readonly DeniedCode[];
/** Error codes that mean "the row exists but this role may not do this". */
const FORBIDDEN_CODES = ["FORBIDDEN"] as const satisfies readonly DeniedCode[];

async function expectDenied(
  response: Response,
  label: string,
  expected: readonly DeniedCode[],
): Promise<void> {
  const body = await readJson(response);
  const code = String(body.error?.code ?? "");
  // Every call site passes a named error code, so the status always comes from
  // the map. A code missing from the map is now a type error at the call site
  // instead of a silently accepted numeric status.
  const allowedStatuses = expected.map((entry) => STATUS_BY_CODE[entry]);

  expect(
    allowedStatuses,
    `${label}: got HTTP ${response.status} ${code}`,
  ).toContain(response.status);
  expect(expected, `${label}: error code must match the status`).toContain(code);
  expect(body.success, `${label}: failure envelope`).toBe(false);
  expect(body.data, `${label}: no data leaked`).toBeNull();
}

/**
 * Attempts a foreign mutation and asserts it produced no change in workspace B.
 *
 * The snapshot is taken before the call and compared after, so a handler that
 * returns 404 but still wrote a row (or an activity log in the wrong tenant)
 * fails here.
 */
async function expectNoChangeInB(
  label: string,
  action: () => Promise<Response>,
  expected: readonly DeniedCode[],
): Promise<void> {
  const before = await snapshotB();
  const response = await action();

  await expectDenied(response, label, expected);
  expect(await snapshotB(), `${label}: workspace B must stay untouched`).toEqual(before);
}

/**
 * Full row-level snapshot of workspace B, one entry per tenant table.
 *
 * An earlier version listed ten hand-picked rows plus four counters. That
 * proved only that *those* rows were unchanged: a Decimal or Date edited on a
 * third proposal revision, an `attempts` bump on another automation event or a
 * rewritten `activityLog.metadata`/`detail` stayed invisible. Comparing whole
 * tables (`toEqual`, ordered by `id`) removes the guessing — anything any
 * foreign call writes inside B shows up here, including rows the fixture never
 * created.
 *
 * `ProposalItem` and `AIAnalysis` carry no `workspaceId` of their own, so they
 * are reached through their parent (`revision.workspaceId` /
 * `lead.workspaceId`). `Workspace` itself is included so a foreign call cannot
 * rename or otherwise touch tenant B's own record.
 *
 * The fixture keeps 1-2 rows per table, so the extra reads are cheap.
 */
type BSnapshot = {
  workspace: unknown[];
  company: unknown[];
  contact: unknown[];
  lead: unknown[];
  task: unknown[];
  aiAnalysis: unknown[];
  proposal: unknown[];
  proposalRevision: unknown[];
  proposalItem: unknown[];
  proposalAcceptance: unknown[];
  order: unknown[];
  orderItem: unknown[];
  payment: unknown[];
  refund: unknown[];
  financialLedgerEvent: unknown[];
  activityLog: unknown[];
  automationEvent: unknown[];
  integration: unknown[];
  user: unknown[];
};

async function snapshotB(): Promise<BSnapshot> {
  const workspaceId = fxB.workspaceId;
  // Every list is ordered by id so two snapshots of an unchanged workspace are
  // byte-identical in `toEqual`, regardless of Postgres row order.
  const byId = { orderBy: { id: "asc" } } as const;

  const [
    workspace,
    company,
    contact,
    lead,
    task,
    aiAnalysis,
    proposal,
    proposalRevision,
    proposalItem,
    proposalAcceptance,
    order,
    orderItem,
    payment,
    refund,
    financialLedgerEvent,
    activityLog,
    automationEvent,
    integration,
    user,
  ] = await Promise.all([
    prisma.workspace.findMany({ where: { id: workspaceId }, ...byId }),
    prisma.company.findMany({ where: { workspaceId }, ...byId }),
    prisma.contact.findMany({ where: { workspaceId }, ...byId }),
    prisma.lead.findMany({ where: { workspaceId }, ...byId }),
    prisma.task.findMany({ where: { workspaceId }, ...byId }),
    prisma.aIAnalysis.findMany({ where: { lead: { workspaceId } }, ...byId }),
    prisma.proposal.findMany({ where: { workspaceId }, ...byId }),
    prisma.proposalRevision.findMany({ where: { workspaceId }, ...byId }),
    // ProposalItem has no workspaceId: scope it through the revision.
    prisma.proposalItem.findMany({ where: { revision: { workspaceId } }, ...byId }),
    prisma.proposalAcceptance.findMany({ where: { workspaceId }, ...byId }),
    prisma.order.findMany({ where: { workspaceId }, ...byId }),
    prisma.orderItem.findMany({ where: { workspaceId }, ...byId }),
    prisma.payment.findMany({ where: { workspaceId }, ...byId }),
    prisma.refund.findMany({ where: { workspaceId }, ...byId }),
    prisma.financialLedgerEvent.findMany({ where: { workspaceId }, ...byId }),
    prisma.activityLog.findMany({ where: { workspaceId }, ...byId }),
    prisma.automationEvent.findMany({ where: { workspaceId }, ...byId }),
    prisma.integration.findMany({ where: { workspaceId }, ...byId }),
    prisma.user.findMany({ where: { workspaceId }, ...byId }),
  ]);

  return {
    workspace,
    company,
    contact,
    lead,
    task,
    aiAnalysis,
    proposal,
    proposalRevision,
    proposalItem,
    proposalAcceptance,
    order,
    orderItem,
    payment,
    refund,
    financialLedgerEvent,
    activityLog,
    automationEvent,
    integration,
    user,
  };
}

function asUser(user: SessionUser): void {
  vi.mocked(requireUser).mockResolvedValue(user);
  // The mocked module replaces the real requireRole, so reinstating its
  // behaviour keeps route-level role guards honest in these tests. A real
  // AppError is required: `handleApiError` only maps AppError instances to a
  // status, so a plain Error would surface as INTERNAL_ERROR 500.
  vi.mocked(requireRole).mockImplementation(
    (current: SessionUser, allowed: readonly Role[]) => {
      if (!allowed.includes(current.role)) {
        throw new AppError("FORBIDDEN", "Insufficient permissions");
      }
    },
  );
}

/** Serialises any payload for substring checks against foreign secrets. */
function stringify(value: unknown): string {
  return JSON.stringify(value ?? null);
}

function expectNoSecretB(payload: unknown, label: string): void {
  const text = stringify(payload);

  for (const [name, secret] of Object.entries(secrets)) {
    expect(text.includes(secret), `${label}: response must not contain ${name}`).toBe(
      false,
    );
  }
}

function idsOf(value: unknown): string[] {
  const found: string[] = [];
  const foreignIds = new Set(
    [
      fxB?.workspaceId,
      fxB?.companyId,
      fxB?.contactId,
      fxB?.leadId,
      fxB?.taskId,
      fxB?.draftProposalId,
      fxB?.draftRevisionId,
      fxB?.issuedProposalId,
      fxB?.issuedRevisionId,
      fxB?.orderId,
      fxB?.automationEventId,
      ...Object.values(fxB?.userIds ?? {}),
    ].filter(Boolean),
  );

  const walk = (node: unknown): void => {
    if (typeof node === "string") {
      if (foreignIds.has(node)) found.push(node);
      return;
    }

    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }

    if (node && typeof node === "object") {
      for (const item of Object.values(node)) walk(item);
    }
  };

  walk(value);

  return found;
}

function expectNoForeignIds(payload: unknown, label: string): void {
  expect(idsOf(payload), `${label}: response must not expose workspace B ids`).toEqual(
    [],
  );
}


// ---------------------------------------------------------------------------
// fixture
// ---------------------------------------------------------------------------

let companySeq = 0;

async function createWorkspaceFixture(
  tag: "a" | "b",
  options: { automationAttempts?: number } = {},
): Promise<WorkspaceFixture> {
  const workspace = await prisma.workspace.create({
    data: {
      name: `HTTP Matrix ${tag.toUpperCase()} ${suffix}`,
      slug: `hrm-${tag}-${suffix}`,
    },
  });
  registerFixtureWorkspace(scope, workspace.id);

  const users = {} as Record<RoleName, SessionUser>;
  const userIds = {} as Record<RoleName, string>;

  for (const role of ROLES) {
    const user = await prisma.user.create({
      data: {
        workspaceId: workspace.id,
        name:
          tag === "b" && role === "ADMIN"
            ? secrets.userBName
            : `${role} ${tag.toUpperCase()} ${suffix}`,
        email: `hrm-${tag}-${role.toLowerCase()}-${suffix}@example.test`,
        passwordHash: "not-used-in-this-test",
        role: role as Role,
      },
    });

    users[role] = {
      id: user.id,
      name: user.name,
      email: user.email,
      role,
      workspaceId: workspace.id,
      workspaceName: workspace.name,
    };
    userIds[role] = user.id;
  }

  const adminId = userIds.ADMIN;

  const isB = tag === "b";

  const company = await prisma.company.create({
    data: {
      workspaceId: workspace.id,
      name: isB ? secrets.companyB : `${prefix} Company A`,
      legalName: `${prefix} Legal ${tag}`,
      createdById: adminId,
      updatedById: adminId,
    },
  });

  const contact = await prisma.contact.create({
    data: {
      workspaceId: workspace.id,
      name: isB ? secrets.contactB : `${prefix} Contact A`,
      companyId: company.id,
      company: company.name,
      email: isB ? secrets.contactBEmail : `hrm-contact-a-${suffix}@example.test`,
      createdById: adminId,
      updatedById: adminId,
    },
  });

  const lead = await prisma.lead.create({
    data: {
      workspaceId: workspace.id,
      title: isB ? secrets.leadB : `${prefix} Lead A`,
      message: `${prefix} message ${tag}`,
      contactId: contact.id,
      assignedToId: adminId,
      createdById: adminId,
      updatedById: adminId,
    },
  });

  const task = await prisma.task.create({
    data: {
      workspaceId: workspace.id,
      title: isB ? secrets.taskB : `${prefix} Task A`,
      leadId: lead.id,
      contactId: contact.id,
      assignedToId: adminId,
      createdById: adminId,
      updatedById: adminId,
    },
  });

  const clientSnapshot = {
    type: "B2B" as const,
    company: { id: company.id, name: company.name, inn: null, legalName: company.legalName },
    contact: { id: contact.id, name: contact.name, email: contact.email },
  };

  const amount = "1500.00";

  companySeq += 1;

  const draftProposal = await prisma.proposal.create({
    data: {
      workspaceId: workspace.id,
      number: `HRM-DRAFT-${tag}-${suffix}-${companySeq}`,
      title: isB ? secrets.proposalB : `${prefix} Draft proposal A`,
      status: "DRAFT",
      currency: "RUB",
      companyId: company.id,
      contactId: contact.id,
      createdById: adminId,
      updatedById: adminId,
    },
  });

  const draftRevision = await prisma.proposalRevision.create({
    data: {
      workspaceId: workspace.id,
      proposalId: draftProposal.id,
      revisionNumber: 1,
      status: "DRAFT",
      currency: "RUB",
      clientSnapshot,
      title: isB ? secrets.proposalB : `${prefix} Draft proposal A`,
      validUntil: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      subtotalAmount: amount,
      totalAmount: amount,
      createdById: adminId,
      items: {
        create: [
          {
            position: 1,
            name: `${prefix} line`,
            unit: "шт.",
            quantity: "1",
            unitPrice: amount,
            lineSubtotal: amount,
            lineDiscount: "0",
            lineTotal: amount,
          },
        ],
      },
    },
  });

  await prisma.proposal.update({
    where: { id: draftProposal.id },
    data: { currentRevisionId: draftRevision.id },
  });

  const issuedProposal = await prisma.proposal.create({
    data: {
      workspaceId: workspace.id,
      number: `HRM-ISSUED-${tag}-${suffix}`,
      title: `${prefix} Issued proposal ${tag}`,
      status: "ISSUED",
      currency: "RUB",
      companyId: company.id,
      contactId: contact.id,
      createdById: adminId,
      updatedById: adminId,
    },
  });

  const issuedRevision = await prisma.proposalRevision.create({
    data: {
      workspaceId: workspace.id,
      proposalId: issuedProposal.id,
      revisionNumber: 1,
      status: "ISSUED",
      currency: "RUB",
      clientSnapshot,
      title: `${prefix} Issued proposal ${tag}`,
      validUntil: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      issuedAt: new Date(),
      subtotalAmount: amount,
      totalAmount: amount,
      createdById: adminId,
      items: {
        create: [
          {
            position: 1,
            name: `${prefix} line`,
            unit: "шт.",
            quantity: "1",
            unitPrice: amount,
            lineSubtotal: amount,
            lineDiscount: "0",
            lineTotal: amount,
          },
        ],
      },
    },
  });

  await prisma.proposal.update({
    where: { id: issuedProposal.id },
    data: { currentRevisionId: issuedRevision.id },
  });

  const order = await prisma.order.create({
    data: {
      workspaceId: workspace.id,
      number: `HRM-ORD-${tag}-${suffix}`,
      proposalId: issuedProposal.id,
      acceptedRevisionId: issuedRevision.id,
      companyId: company.id,
      contactId: contact.id,
      clientSnapshot,
      title: isB ? secrets.orderB : `${prefix} Order A`,
      status: "NEW",
      currency: "RUB",
      subtotalAmount: amount,
      discountAmount: "0",
      taxAmount: "0",
      totalAmount: amount,
      outstandingAmount: amount,
      createdById: adminId,
      updatedById: adminId,
    },
  });

  const automationEvent = await prisma.automationEvent.create({
    data: {
      workspaceId: workspace.id,
      eventType: "lead.created",
      entityId: lead.id,
      payload: {
        leadId: lead.id,
        title: isB ? secrets.projectB : `${prefix} event A`,
      },
      status: "FAILED",
      idempotencyKey: `hrm-${tag}-${suffix}`,
      attempts: options.automationAttempts ?? 0,
      lastError: "test failure",
    },
  });

  return {
    workspaceId: workspace.id,
    workspaceName: workspace.name,
    companyId: company.id,
    contactId: contact.id,
    leadId: lead.id,
    taskId: task.id,
    draftProposalId: draftProposal.id,
    draftRevisionId: draftRevision.id,
    draftRevisionUpdatedAt: draftRevision.updatedAt,
    issuedProposalId: issuedProposal.id,
    issuedRevisionId: issuedRevision.id,
    orderId: order.id,
    automationEventId: automationEvent.id,
    users,
    userIds,
  };
}

/**
 * Creates a dedicated FAILED event in workspace A for a single retry scenario.
 *
 * Every test owns its event so status, `attempts` and the retry log counter
 * cannot leak between cases. `createdAt` is only overridden for the expiry case;
 * the default keeps the row well inside the 24-hour window.
 */
async function createRetryEvent(overrides: {
  status?: "PENDING" | "SENT" | "RETRYING" | "FAILED" | "DELIVERED";
  attempts?: number;
  lastError?: string | null;
  createdAt?: Date;
} = {}): Promise<string> {
  const event = await prisma.automationEvent.create({
    data: {
      workspaceId: fxA.workspaceId,
      eventType: "lead.created",
      entityId: fxA.leadId,
      payload: {},
      status: overrides.status ?? "FAILED",
      attempts: overrides.attempts ?? 2,
      lastError: overrides.lastError === undefined ? "test failure" : overrides.lastError,
      idempotencyKey: `hrm-retry-${randomUUID()}`,
      ...(overrides.createdAt ? { createdAt: overrides.createdAt } : {}),
    },
  });

  return event.id;
}

function proposalUpdateBody(revisionUpdatedAt: Date): Record<string, unknown> {
  return {
    title: `${prefix} updated`,
    companyId: fxB?.companyId ?? undefined,
    currentRevisionId: fxB?.draftRevisionId,
    items: [
      {
        name: `${prefix} line`,
        unit: "шт.",
        quantity: "1",
        unitPrice: "1000.00",
      },
    ],
    expectedUpdatedAt: revisionUpdatedAt.toISOString(),
  };
}

beforeAll(async () => {
  await ensureLiveTestDatabase();
  await purgeStaleFixtures(["HTTP Matrix A", "HTTP Matrix B", "hrm-a-", "hrm-b-"]);

  scope = await createFixtureScope("http-role-matrix");

  try {
    fxA = await createWorkspaceFixture("a", { automationAttempts: 2 });
    fxB = await createWorkspaceFixture("b");
  } catch (error) {
    await cleanupFixtureScope(scope);
    throw error;
  }
}, 120_000);

afterAll(async () => {
  await cleanupFixtureScope(scope);
});

beforeEach(() => {
  resetRateLimitStore();
});

// ---------------------------------------------------------------------------
// 1. session workspace isolation for every role
// ---------------------------------------------------------------------------

describe("HTTP role matrix — foreign workspace reads", () => {
  for (const role of ROLES) {
    it(`1.${role}: foreign single-row reads resolve to NOT_FOUND without business leaks`, async () => {
      asUser(fxA.users[role]);

      const cases: Array<[string, () => Promise<Response>]> = [
        ["company GET", () => companyGet(bareRequest(`/api/companies/${fxB.companyId}`, "GET"), params(fxB.companyId))],
        ["contact GET", () => contactGet(bareRequest(`/api/contacts/${fxB.contactId}`, "GET"), params(fxB.contactId))],
        ["lead GET", () => leadGet(bareRequest(`/api/leads/${fxB.leadId}`, "GET"), params(fxB.leadId))],
        ["task GET", () => taskGet(bareRequest(`/api/tasks/${fxB.taskId}`, "GET"), params(fxB.taskId))],
        ["proposal GET", () => proposalGet(bareRequest(`/api/proposals/${fxB.draftProposalId}`, "GET"), params(fxB.draftProposalId))],
        ["order GET", () => orderGet(bareRequest(`/api/orders/${fxB.orderId}`, "GET"), params(fxB.orderId))],
      ];

      for (const [label, call] of cases) {
        const response = await call();
        await expectDenied(
          response,
          `${role} ${label}`,
          role === "OPERATOR" && label === "order GET"
            ? FORBIDDEN_CODES
            : NOT_AVAILABLE_CODES,
        );
      }

      // Foreign and non-existent ids must look the same to the caller.
      const missing = randomUUID();
      const foreign = await companyGet(
        bareRequest(`/api/companies/${fxB.companyId}`, "GET"),
        params(fxB.companyId),
      );
      const absent = await companyGet(
        bareRequest(`/api/companies/${missing}`, "GET"),
        params(missing),
      );

      expect(foreign.status).toBe(absent.status);
      expect(await readJson(foreign)).toEqual(await readJson(absent));
    });
  }

  for (const role of ROLES) {
    it(`1.lists.${role}: list endpoints contain no row of workspace B`, async () => {
      asUser(fxA.users[role]);

      const lists: Array<[string, () => Promise<Response>]> = [
        ["companies", () => companiesGet(bareRequest("/api/companies?limit=100", "GET"))],
        ["contacts", () => contactsGet(bareRequest("/api/contacts?limit=100", "GET"))],
        ["leads", () => leadsGet(bareRequest("/api/leads?limit=100", "GET"))],
        ["tasks", () => tasksGet(bareRequest("/api/tasks?limit=100", "GET"))],
        ["proposals", () => proposalsGet(bareRequest("/api/proposals?limit=100", "GET"))],
        ["orders", () => ordersGet(bareRequest("/api/orders?limit=100", "GET"))],
        ["automation events", () => automationEventsGet(bareRequest("/api/automation/events?limit=100", "GET"))],
      ];

      for (const [label, call] of lists) {
        const response = await call();

        if (label === "orders" || label === "automation events") {
          // OPERATOR is rejected by the guard; other roles get a scoped page.
          if (role === "OPERATOR") {
            await expectDenied(response, `${role} ${label}`, FORBIDDEN_CODES);
            continue;
          }
        }

        expectStatus(response, 200, `${role} ${label}`);
        const body = await readJson(response);
        expect(body.success, `${role} ${label}`).toBe(true);
        expectNoSecretB(body.data, `${role} ${label}`);
        expectNoForeignIds(body.data, `${role} ${label}`);
      }
    });
  }

  it("1.aggregate: dashboard metrics and activity logs never cover workspace B", async () => {
    asUser(fxA.users.ADMIN);

    const dashboard = await getDashboardData(fxA.users.ADMIN);
    expectNoSecretB(dashboard, "dashboard");
    expectNoForeignIds(dashboard, "dashboard");
    expect(dashboard.metrics.totalLeads).toBeGreaterThanOrEqual(1);

    const activity = await listActivityLogs(fxA.users.ADMIN, {
      page: 1,
      limit: 100,
      search: "",
      sort: "createdAt:desc",
    });
    expect(
      activity.items.every((row) => row.workspaceId === fxA.workspaceId),
      "activity logs must stay in the session workspace",
    ).toBe(true);
    expectNoSecretB(activity, "activity");

    // Automation status is derived from the same workspace-scoped counts.
    const status = await automationStatusGet(bareRequest("/api/automation/status", "GET"));
    expectStatus(status, 200, "automation status");
    const statusBody = await readJson(status);
    expectNoForeignIds(statusBody.data, "automation status");
  });

  it("1.events: OPERATOR has no automation access, ADMIN sees only own workspace", async () => {
    asUser(fxA.users.OPERATOR);
    await expectDenied(
      await automationEventsGet(bareRequest("/api/automation/events", "GET")),
      "OPERATOR automation events",
      FORBIDDEN_CODES,
    );
    await expectDenied(
      await automationStatusGet(bareRequest("/api/automation/status", "GET")),
      "OPERATOR automation status",
      FORBIDDEN_CODES,
    );

    asUser(fxA.users.MANAGER);
    expectStatus(
      await automationEventsGet(bareRequest("/api/automation/events?limit=100", "GET")),
      200,
      "MANAGER automation events",
    );
  });
});

// ---------------------------------------------------------------------------
// 2. foreign ids smuggled into a create body
// ---------------------------------------------------------------------------

describe("HTTP role matrix — foreign ids in create bodies", () => {
  for (const role of ROLES) {
    it(`2.${role}: create with a foreign FK is rejected and writes nothing`, async () => {
      asUser(fxA.users[role]);

      const attempts: Array<[string, () => Promise<Response>]> = [
        [
          "contact POST companyId",
          () =>
            contactsPost(
              jsonRequest("/api/contacts", "POST", {
                name: `${prefix} foreign company contact`,
                companyId: fxB.companyId,
                email: `foreign-company-${role}-${suffix}@example.test`,
              }),
            ),
        ],
        [
          "lead POST contactId",
          () =>
            leadsPost(
              jsonRequest("/api/leads", "POST", {
                title: `${prefix} foreign contact lead`,
                message: "foreign contact",
                contactId: fxB.contactId,
              }),
            ),
        ],
        [
          "lead POST assignedToId",
          () =>
            leadsPost(
              jsonRequest("/api/leads", "POST", {
                title: `${prefix} foreign assignee lead`,
                message: "foreign assignee",
                assignedToId: fxB.userIds.ADMIN,
              }),
            ),
        ],
        [
          "task POST leadId",
          () =>
            tasksPost(
              jsonRequest("/api/tasks", "POST", {
                title: `${prefix} foreign lead task`,
                leadId: fxB.leadId,
              }),
            ),
        ],
        [
          "task POST contactId",
          () =>
            tasksPost(
              jsonRequest("/api/tasks", "POST", {
                title: `${prefix} foreign contact task`,
                contactId: fxB.contactId,
              }),
            ),
        ],
        [
          "task POST assignedToId",
          () =>
            tasksPost(
              jsonRequest("/api/tasks", "POST", {
                title: `${prefix} foreign assignee task`,
                assignedToId: fxB.userIds.MANAGER,
              }),
            ),
        ],
        [
          "proposal POST companyId",
          () =>
            proposalsPost(
              jsonRequest("/api/proposals", "POST", {
                title: `${prefix} foreign proposal`,
                companyId: fxB.companyId,
                items: [{ name: "line", quantity: "1", unitPrice: "100.00" }],
              }),
            ),
        ],
        [
          "proposal POST contactId",
          () =>
            proposalsPost(
              jsonRequest("/api/proposals", "POST", {
                title: `${prefix} foreign proposal contact`,
                contactId: fxB.contactId,
                items: [{ name: "line", quantity: "1", unitPrice: "100.00" }],
              }),
            ),
        ],
        [
          "order POST proposalId",
          () =>
            ordersPost(
              jsonRequest("/api/orders", "POST", { proposalId: fxB.issuedProposalId }),
            ),
        ],
      ];

      for (const [label, call] of attempts) {
        const before = await snapshotB();
        const beforeA = await countA();
        const response = await call();

        await expectDenied(
          response,
          `${role} ${label}`,
          role === "OPERATOR" && label === "order POST proposalId"
            ? FORBIDDEN_CODES
            : NOT_AVAILABLE_CODES,
        );
        expect(await snapshotB(), `${role} ${label}: workspace B untouched`).toEqual(
          before,
        );
        expect(await countA(), `${role} ${label}: nothing created in A`).toEqual(beforeA);
      }
    });
  }

  it("2.admin: assignedToId from another workspace on PATCH is rejected", async () => {
    asUser(fxA.users.ADMIN);

    const before = await snapshotB();
    const leadBefore = await prisma.lead.findUnique({ where: { id: fxA.leadId } });

    const response = await leadPatch(
      jsonRequest(`/api/leads/${fxA.leadId}`, "PATCH", {
        assignedToId: fxB.userIds.ADMIN,
      }),
      params(fxA.leadId),
    );

    await expectDenied(response, "PATCH lead with foreign assignee", NOT_AVAILABLE_CODES);
    expect(await prisma.lead.findUnique({ where: { id: fxA.leadId } })).toEqual(
      leadBefore,
    );
    expect(await snapshotB()).toEqual(before);

    const taskResponse = await taskPatch(
      jsonRequest(`/api/tasks/${fxA.taskId}`, "PATCH", {
        assignedToId: fxB.userIds.MANAGER,
        leadId: fxB.leadId,
      }),
      params(fxA.taskId),
    );
    await expectDenied(
      taskResponse,
      "PATCH task with foreign relations",
      NOT_AVAILABLE_CODES,
    );
    expect(await snapshotB()).toEqual(before);
  });
});

// ---------------------------------------------------------------------------
// 3. foreign mutations on row-level routes
// ---------------------------------------------------------------------------

describe("HTTP role matrix — foreign mutations", () => {
  for (const role of ROLES) {
    it(`3.${role}: PATCH of a foreign row is rejected and changes nothing`, async () => {
      asUser(fxA.users[role]);

      await expectNoChangeInB(
        `${role} company PATCH`,
        () =>
          companyPatch(
            jsonRequest(`/api/companies/${fxB.companyId}`, "PATCH", {
              name: `${prefix} hacked`,
            }),
            params(fxB.companyId),
          ),
        NOT_AVAILABLE_CODES,
      );

      await expectNoChangeInB(
        `${role} contact PATCH`,
        () =>
          contactPatch(
            jsonRequest(`/api/contacts/${fxB.contactId}`, "PATCH", {
              name: `${prefix} hacked`,
            }),
            params(fxB.contactId),
          ),
        NOT_AVAILABLE_CODES,
      );

      await expectNoChangeInB(
        `${role} lead PATCH`,
        () =>
          leadPatch(
            jsonRequest(`/api/leads/${fxB.leadId}`, "PATCH", {
              title: `${prefix} hacked`,
            }),
            params(fxB.leadId),
          ),
        NOT_AVAILABLE_CODES,
      );

      await expectNoChangeInB(
        `${role} task PATCH`,
        () =>
          taskPatch(
            jsonRequest(`/api/tasks/${fxB.taskId}`, "PATCH", {
              title: `${prefix} hacked`,
            }),
            params(fxB.taskId),
          ),
        NOT_AVAILABLE_CODES,
      );

      await expectNoChangeInB(
        `${role} order PATCH`,
        () =>
          orderPatch(
            jsonRequest(`/api/orders/${fxB.orderId}`, "PATCH", { status: "CANCELLED" }),
            params(fxB.orderId),
          ),
        role === "OPERATOR" ? FORBIDDEN_CODES : NOT_AVAILABLE_CODES,
      );

      await expectNoChangeInB(
        `${role} proposal PATCH`,
        () =>
          proposalPatch(
            jsonRequest(
              `/api/proposals/${fxB.draftProposalId}`,
              "PATCH",
              proposalUpdateBody(fxB.draftRevisionUpdatedAt),
            ),
            params(fxB.draftProposalId),
          ),
        NOT_AVAILABLE_CODES,
      );
    });

    it(`3.delete.${role}: DELETE of a foreign row follows DELETE_ROLES and changes nothing`, async () => {
      asUser(fxA.users[role]);
      const allowed = (DELETE_ROLES as readonly string[]).includes(role);

      const attempts: Array<[string, () => Promise<Response>]> = [
        [
          "company DELETE",
          () =>
            companyDelete(
              jsonRequest(`/api/companies/${fxB.companyId}`, "DELETE", undefined),
              params(fxB.companyId),
            ),
        ],
        [
          "contact DELETE",
          () =>
            contactDelete(
              jsonRequest(`/api/contacts/${fxB.contactId}`, "DELETE", undefined),
              params(fxB.contactId),
            ),
        ],
        [
          "lead DELETE",
          () =>
            leadDelete(
              jsonRequest(`/api/leads/${fxB.leadId}`, "DELETE", undefined),
              params(fxB.leadId),
            ),
        ],
        [
          "task DELETE",
          () =>
            taskDelete(
              jsonRequest(`/api/tasks/${fxB.taskId}`, "DELETE", undefined),
              params(fxB.taskId),
            ),
        ],
      ];

      for (const [label, call] of attempts) {
        await expectNoChangeInB(
          `${role} ${label}`,
          call,
          allowed ? NOT_AVAILABLE_CODES : FORBIDDEN_CODES,
        );
      }
    });
  }
});

// ---------------------------------------------------------------------------
// 4. proposal lifecycle across the workspace boundary
// ---------------------------------------------------------------------------

describe("HTTP role matrix — proposal lifecycle across workspaces", () => {
  for (const role of ROLES) {
    it(`4.${role}: issue/revisions/accept/decline/expire on a foreign proposal change nothing`, async () => {
      asUser(fxA.users[role]);
      const canAccept = role !== "OPERATOR";

      const lifecycle: Array<[string, () => Promise<Response>, readonly DeniedCode[]]> = [
        [
          "issue",
          () =>
            proposalIssue(
              jsonRequest(`/api/proposals/${fxB.draftProposalId}/issue`, "POST", undefined),
              params(fxB.draftProposalId),
            ),
          NOT_AVAILABLE_CODES,
        ],
        [
          "revisions POST",
          () =>
            proposalRevisions(
              jsonRequest(
                `/api/proposals/${fxB.issuedProposalId}/revisions`,
                "POST",
                undefined,
              ),
              params(fxB.issuedProposalId),
            ),
          NOT_AVAILABLE_CODES,
        ],
        [
          "accept",
          () =>
            proposalAccept(
              jsonRequest(`/api/proposals/${fxB.issuedProposalId}/accept`, "POST", {
                method: "EMAIL",
                revisionId: fxB.issuedRevisionId,
              }),
              params(fxB.issuedProposalId),
            ),
          canAccept ? NOT_AVAILABLE_CODES : FORBIDDEN_CODES,
        ],
        [
          "decline",
          () =>
            proposalDecline(
              jsonRequest(`/api/proposals/${fxB.issuedProposalId}/decline`, "POST", {
                reason: "cross workspace",
                revisionId: fxB.issuedRevisionId,
              }),
              params(fxB.issuedProposalId),
            ),
          canAccept ? NOT_AVAILABLE_CODES : FORBIDDEN_CODES,
        ],
        [
          "expire",
          () =>
            proposalExpire(
              jsonRequest(`/api/proposals/${fxB.issuedProposalId}/expire`, "POST", {
                revisionId: fxB.issuedRevisionId,
              }),
              params(fxB.issuedProposalId),
            ),
          canAccept ? NOT_AVAILABLE_CODES : FORBIDDEN_CODES,
        ],
      ];

      for (const [label, call, expected] of lifecycle) {
        await expectNoChangeInB(`${role} proposal ${label}`, call, expected);
      }
    });
  }

  it("4.own: OPERATOR is denied accept/decline/expire on its OWN proposal", async () => {
    asUser(fxA.users.OPERATOR);

    const draftBefore = await prisma.proposal.findUnique({
      where: { id: fxA.draftProposalId },
    });

    // Issue has no role gate at service level, so OPERATOR may issue its own
    // draft. That behaviour is recorded here rather than asserted as desired.
    const issueResponse = await proposalIssue(
      jsonRequest(`/api/proposals/${fxA.draftProposalId}/issue`, "POST", undefined),
      params(fxA.draftProposalId),
    );

    expectStatus(issueResponse, 200, "OPERATOR issue own draft");

    const acceptResponse = await proposalAccept(
      jsonRequest(`/api/proposals/${fxA.issuedProposalId}/accept`, "POST", {
        method: "EMAIL",
        revisionId: fxA.issuedRevisionId,
      }),
      params(fxA.issuedProposalId),
    );
    await expectDenied(acceptResponse, "OPERATOR accept own proposal", FORBIDDEN_CODES);

    const declineResponse = await proposalDecline(
      jsonRequest(`/api/proposals/${fxA.issuedProposalId}/decline`, "POST", {
        reason: "operator decline",
        revisionId: fxA.issuedRevisionId,
      }),
      params(fxA.issuedProposalId),
    );
    await expectDenied(
      declineResponse,
      "OPERATOR decline own proposal",
      FORBIDDEN_CODES,
    );

    const expireResponse = await proposalExpire(
      jsonRequest(`/api/proposals/${fxA.issuedProposalId}/expire`, "POST", {
        revisionId: fxA.issuedRevisionId,
      }),
      params(fxA.issuedProposalId),
    );
    await expectDenied(expireResponse, "OPERATOR expire own proposal", FORBIDDEN_CODES);

    // ADMIN of the same workspace is allowed to accept.
    asUser(fxA.users.ADMIN);
    const adminAccept = await proposalAccept(
      jsonRequest(`/api/proposals/${fxA.issuedProposalId}/accept`, "POST", {
        method: "EMAIL",
        revisionId: fxA.issuedRevisionId,
      }),
      params(fxA.issuedProposalId),
    );
    expectStatus(adminAccept, 201, "ADMIN accept own proposal");

    // The draft the OPERATOR issued is now ISSUED, not DRAFT.
    const draftAfter = await prisma.proposal.findUnique({
      where: { id: fxA.draftProposalId },
    });
    expect(draftBefore?.status).toBe("DRAFT");
    expect(draftAfter?.status).toBe("ISSUED");
  });

  it("4.order: OPERATOR cannot read or convert orders, ADMIN cannot convert a foreign proposal", async () => {
    asUser(fxA.users.OPERATOR);
    await expectDenied(
      await ordersGet(bareRequest("/api/orders", "GET")),
      "OPERATOR orders list",
      FORBIDDEN_CODES,
    );

    asUser(fxA.users.ADMIN);
    const before = await snapshotB();
    const response = await ordersPost(
      jsonRequest("/api/orders", "POST", { proposalId: fxB.issuedProposalId }),
    );
    await expectDenied(response, "ADMIN convert foreign proposal", NOT_AVAILABLE_CODES);
    expect(await snapshotB()).toEqual(before);
  });
});

// ---------------------------------------------------------------------------
// 5. automation retry across the workspace boundary
// ---------------------------------------------------------------------------

describe("HTTP role matrix — automation retry isolation", () => {
  // Without a webhook URL the dispatcher cannot deliver: it keeps RETRYING and
  // records a diagnostic. That is the state these assertions rely on.
  beforeEach(() => {
    vi.stubEnv("N8N_WEBHOOK_URL", "");
    vi.stubEnv("N8N_WEBHOOK_SECRET", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("5.retry: a foreign FAILED event cannot be retried and keeps its state", async () => {
    const eventBefore = await prisma.automationEvent.findUnique({
      where: { id: fxB.automationEventId },
    });
    expect(eventBefore?.status).toBe("FAILED");

    for (const role of ["ADMIN", "MANAGER", "OPERATOR"] as const) {
      asUser(fxA.users[role]);
      const before = await snapshotB();

      await expectDenied(
        await callRetryRoute(fxB.automationEventId),
        `${role} retry foreign event`,
        role === "OPERATOR" ? FORBIDDEN_CODES : NOT_AVAILABLE_CODES,
      );
      expect(await snapshotB(), `${role}: foreign event untouched`).toEqual(before);
    }

    const eventAfter = await prisma.automationEvent.findUnique({
      where: { id: fxB.automationEventId },
    });
    expect(eventAfter?.status).toBe("FAILED");
    expect(eventAfter?.attempts).toBe(eventBefore?.attempts);
  });

  it("5.own: MANUALLY retried own event flips to RETRYING, foreign event stays FAILED", async () => {
    asUser(fxA.users.MANAGER);

    const eventId = fxA.automationEventId;
    const eventBefore = await prisma.automationEvent.findUnique({ where: { id: eventId } });
    expect(eventBefore?.status).toBe("FAILED");
    expect(eventBefore?.attempts).toBe(2);
    expect(eventBefore?.lastError).toBe("test failure");

    const idempotencyKey = eventBefore?.idempotencyKey;
    const eventCountBefore = await prisma.automationEvent.count({
      where: { workspaceId: fxA.workspaceId },
    });
    const retryLogsBefore = await countRetryLogs(eventId);

    const response = await callRetryRoute(eventId);
    expectStatus(response, 200, "MANAGER retry own event");

    const body = await readRetryBody(response);
    expect(body.success).toBe(true);
    expect(body.data.event?.id).toBe(eventId);
    expect(body.data.event?.status).toBe("RETRYING");
    expect(body.data.event?.attempts).toBe(0);
    expect(typeof body.data.dispatched).toBe("boolean");
    expect(body.data.dispatched).toBe(true);

    const own = await prisma.automationEvent.findUnique({ where: { id: eventId } });
    // No n8n is configured, so the dispatcher keeps the event RETRYING and only
    // replaces lastError with a diagnostic. `null` is deliberately not required.
    expect(own?.status).toBe("RETRYING");
    expect(own?.attempts).toBe(0);
    expect(own?.lastError).not.toBe("test failure");
    expect(own?.idempotencyKey).toBe(idempotencyKey);

    expect(
      await prisma.automationEvent.count({ where: { workspaceId: fxA.workspaceId } }),
      "retry must reuse the existing event",
    ).toBe(eventCountBefore);

    expect(await countRetryLogs(eventId)).toBe(retryLogsBefore + 1);
    const logs = await prisma.activityLog.findMany({
      where: {
        workspaceId: fxA.workspaceId,
        entityType: "automation",
        entityId: eventId,
        action: "automation.retry_requested",
      },
    });
    expect(logs).toHaveLength(1);
    const log = logs[0];
    expect(log).toBeDefined();
    expect(log?.actorId).toBe(fxA.userIds.MANAGER);
    expect(log?.workspaceId).toBe(fxA.workspaceId);
    expect(log?.entityId).toBe(eventId);
    expect(log?.entityType).toBe("automation");
    expect(log?.action).toBe("automation.retry_requested");
    expect(log?.metadata).toMatchObject({ idempotencyKey });

    const foreign = await prisma.automationEvent.findUnique({
      where: { id: fxB.automationEventId },
    });
    expect(foreign?.status).toBe("FAILED");
  });

  it("5.own.sent: retrying a non-FAILED own event is CONFLICT and changes nothing", async () => {
    asUser(fxA.users.MANAGER);
    const eventId = await createRetryEvent({ status: "SENT" });
    const before = await prisma.automationEvent.findUnique({ where: { id: eventId } });

    await expectDenied(
      await callRetryRoute(eventId),
      "MANAGER retry SENT event",
      ["CONFLICT"],
    );

    expect(await prisma.automationEvent.findUnique({ where: { id: eventId } })).toEqual(
      before,
    );
    expect(await countRetryLogs(eventId)).toBe(0);
  });

  it("5.own.expired: retrying an event older than 24h is CONFLICT and changes nothing", async () => {
    asUser(fxA.users.MANAGER);
    const eventId = await createRetryEvent({
      createdAt: new Date(Date.now() - MAX_EVENT_AGE_MS - 60_000),
    });
    const before = await prisma.automationEvent.findUnique({ where: { id: eventId } });

    await expectDenied(
      await callRetryRoute(eventId),
      "MANAGER retry expired event",
      ["CONFLICT"],
    );

    expect(await prisma.automationEvent.findUnique({ where: { id: eventId } })).toEqual(
      before,
    );
    expect(await countRetryLogs(eventId)).toBe(0);
  });

  it("5.own.repeat: a second retry of the same event is CONFLICT with one log", async () => {
    asUser(fxA.users.MANAGER);
    const eventId = await createRetryEvent();
    const idempotencyKey = (
      await prisma.automationEvent.findUnique({ where: { id: eventId } })
    )?.idempotencyKey;

    expectStatus(await callRetryRoute(eventId), 200, "first retry");
    await expectDenied(
      await callRetryRoute(eventId),
      "second retry of the same event",
      ["CONFLICT"],
    );

    const event = await prisma.automationEvent.findUnique({ where: { id: eventId } });
    expect(event?.status).toBe("RETRYING");
    expect(event?.attempts).toBe(0);
    expect(await countRetryLogs(eventId)).toBe(1);
    expect(
      await prisma.automationEvent.count({ where: { idempotencyKey: idempotencyKey! } }),
    ).toBe(1);
  });

  it("5.own.operator: OPERATOR cannot retry its own event", async () => {
    asUser(fxA.users.OPERATOR);
    const eventId = await createRetryEvent();
    const before = await prisma.automationEvent.findUnique({ where: { id: eventId } });

    await expectDenied(
      await callRetryRoute(eventId),
      "OPERATOR retry own event",
      FORBIDDEN_CODES,
    );

    expect(await prisma.automationEvent.findUnique({ where: { id: eventId } })).toEqual(
      before,
    );
    expect(await countRetryLogs(eventId)).toBe(0);
  });

  it("5.own.origin: a missing Origin header is FORBIDDEN and changes nothing", async () => {
    asUser(fxA.users.MANAGER);
    const eventId = await createRetryEvent();
    const before = await prisma.automationEvent.findUnique({ where: { id: eventId } });

    await expectDenied(
      await callRetryRoute(eventId, { origin: null }),
      "retry without Origin",
      FORBIDDEN_CODES,
    );

    expect(await prisma.automationEvent.findUnique({ where: { id: eventId } })).toEqual(
      before,
    );
    expect(await countRetryLogs(eventId)).toBe(0);
  });

  it("5.own.session: a missing session is UNAUTHORIZED and changes nothing", async () => {
    asUser(fxA.users.MANAGER);
    const eventId = await createRetryEvent();
    const before = await prisma.automationEvent.findUnique({ where: { id: eventId } });

    vi.mocked(requireUser).mockRejectedValueOnce(
      new AppError("UNAUTHORIZED", "Authentication required"),
    );

    await expectDenied(
      await callRetryRoute(eventId),
      "retry without session",
      ["UNAUTHORIZED"],
    );

    expect(await prisma.automationEvent.findUnique({ where: { id: eventId } })).toEqual(
      before,
    );
    expect(await countRetryLogs(eventId)).toBe(0);
  });

  it("5.own.rate: the 31st retry within a minute is RATE_LIMITED", async () => {
    asUser(fxA.users.MANAGER);
    const eventId = await createRetryEvent();
    resetRateLimitStore();

    try {
      const statuses: number[] = [];

      // The bucket is per user, so 30 sequential calls exhaust it. Only the
      // first one reaches the service and writes a log; the rest are CONFLICT.
      for (let attempt = 0; attempt < 30; attempt += 1) {
        statuses.push((await callRetryRoute(eventId)).status);
      }

      expect(statuses[0], "first retry in the window").toBe(200);
      expect(
        statuses.slice(1),
        "retries 2-30 must be rejected by the service, not the limiter",
      ).toEqual(Array.from({ length: 29 }, () => 409));

      const limited = await callRetryRoute(eventId);
      expectStatus(limited, 429, "31st retry");
      const retryAfter = Number(limited.headers.get("retry-after"));
      expect(Number.isFinite(retryAfter), "Retry-After must be numeric").toBe(true);
      expect(retryAfter).toBeGreaterThan(0);
      await expectDenied(limited, "31st retry", ["RATE_LIMITED"]);

      expect(await countRetryLogs(eventId)).toBe(1);
    } finally {
      resetRateLimitStore();
    }
  });

  it("5.own.parallel: two simultaneous retries yield one 200, one 409 and one log", async () => {
    asUser(fxA.users.MANAGER);
    const eventId = await createRetryEvent();
    const idempotencyKey = (
      await prisma.automationEvent.findUnique({ where: { id: eventId } })
    )?.idempotencyKey;

    // Both requests share the same rate-limit bucket; 30 is far above 2.
    const [first, second] = await Promise.all([
      callRetryRoute(eventId),
      callRetryRoute(eventId),
    ]);

    expect([first.status, second.status].sort()).toEqual([200, 409]);

    const event = await prisma.automationEvent.findUnique({ where: { id: eventId } });
    expect(event?.status).toBe("RETRYING");
    expect(event?.attempts).toBe(0);
    expect(await countRetryLogs(eventId)).toBe(1);
    expect(
      await prisma.automationEvent.count({ where: { idempotencyKey: idempotencyKey! } }),
    ).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// count helper for "nothing created in A"
// ---------------------------------------------------------------------------

async function countA(): Promise<Record<string, number>> {
  const [
    companies,
    contacts,
    leads,
    tasks,
    proposals,
    revisions,
    items,
    orders,
    activity,
  ] = await Promise.all([
    prisma.company.count({ where: { workspaceId: fxA.workspaceId } }),
    prisma.contact.count({ where: { workspaceId: fxA.workspaceId } }),
    prisma.lead.count({ where: { workspaceId: fxA.workspaceId } }),
    prisma.task.count({ where: { workspaceId: fxA.workspaceId } }),
    prisma.proposal.count({ where: { workspaceId: fxA.workspaceId } }),
    prisma.proposalRevision.count({ where: { workspaceId: fxA.workspaceId } }),
    prisma.proposalItem.count({ where: { revision: { workspaceId: fxA.workspaceId } } }),
    prisma.order.count({ where: { workspaceId: fxA.workspaceId } }),
    prisma.activityLog.count({ where: { workspaceId: fxA.workspaceId } }),
  ]);

  return { companies, contacts, leads, tasks, proposals, revisions, items, orders, activity };
}
