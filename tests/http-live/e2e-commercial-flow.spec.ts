/**
 * Live HTTP commercial-flow E2E: Proposal → Revision → Acceptance → Order.
 *
 * Every step below is a real HTTP request against the Next.js server that
 * `playwright.http.config.ts` starts with `DATABASE_URL=TEST_DATABASE_URL`.
 * Route handlers and services are never imported, so this spec proves the
 * deployed request path (session cookie → CSRF/Origin → Zod → service →
 * Prisma → envelope) rather than an in-process shortcut.
 *
 * Fixtures are namespaced with a per-run suffix so the suite never depends on
 * leftovers from an earlier run and never matches somebody else's row.
 * Cookies, passwords and tokens are never printed.
 */
import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type APIResponse, type TestInfo } from "@playwright/test";
import { request as playwrightRequest } from "@playwright/test";
import {
  expectEnvelope,
  expectNoLeak,
  loginViaApi,
  originOf,
  readJsonBody,
  type DemoRole,
} from "./helpers";

/**
 * A distinct loopback client per role keeps the per-user rate-limit buckets
 * isolated from the security suite, which uses 203.0.113.11-13.
 */
const CLIENT_IPS = {
  ADMIN: "203.0.113.21",
  MANAGER: "203.0.113.22",
  OPERATOR: "203.0.113.23",
} as const satisfies Record<DemoRole, string>;

let BASE_URL = "";

type Ctx = { context: APIRequestContext; dispose: () => Promise<void> };

async function roleContext(role: DemoRole): Promise<Ctx> {
  const { login } = await loginViaApi(BASE_URL, role);

  const context = await playwrightRequest.newContext({
    baseURL: BASE_URL,
    storageState: login.storageState,
    extraHTTPHeaders: { "x-forwarded-for": CLIENT_IPS[role] },
  });

  return { context, dispose: () => context.dispose() };
}

/** Attaches the observed exchange without cookies or tokens. */
async function attach(
  testInfo: TestInfo,
  label: string,
  method: string,
  url: string,
  response: APIResponse,
  body: unknown,
): Promise<void> {
  await testInfo.attach(label, {
    body: JSON.stringify(
      { request: { method, url: `${BASE_URL}${url}` }, status: response.status(), body },
      null,
      2,
    ),
    contentType: "application/json",
  });
}

/**
 * Runs a request and returns the parsed envelope together with the status, so
 * each numbered assertion can report the factual status code it observed.
 */
async function call(
  testInfo: TestInfo,
  label: string,
  context: APIRequestContext,
  method: "GET" | "POST",
  url: string,
  body?: unknown,
): Promise<{ status: number; body: unknown; envelope: ReturnType<typeof expectEnvelope> }> {
  const response =
    method === "GET"
      ? await context.get(url, { failOnStatusCode: false })
      : await context.post(url, {
          data: body as never,
          headers: { origin: originOf(BASE_URL) },
          failOnStatusCode: false,
        });

  const parsed = await readJsonBody(response);
  await attach(testInfo, label, method, url, response, parsed);

  return {
    status: response.status(),
    body: parsed,
    envelope: expectEnvelope(parsed),
  };
}

type Dict = Record<string, unknown>;

function dict(value: unknown, label: string): Dict {
  expect(value, `${label} must be an object`).not.toBeNull();
  expect(typeof value, `${label} must be an object`).toBe("object");
  expect(Array.isArray(value), `${label} must not be an array`).toBe(false);

  return value as Dict;
}

function listItems(value: unknown, label: string): Dict[] {
  const items = dict(value, label).items;
  expect(Array.isArray(items), `${label}.items must be an array`).toBe(true);

  return (items as unknown[]).map((item, index) => dict(item, `${label}.items[${index}]`));
}

function money(value: unknown, label: string): string {
  expect(["string", "number"], `${label} must be a decimal string or number`).toContain(
    typeof value,
  );

  return String(value);
}

test.beforeAll(async ({}, testInfo) => {
  const testUrl = process.env.TEST_DATABASE_URL?.trim();

  expect(testUrl, "TEST_DATABASE_URL must be present").toBeTruthy();
  expect(testUrl, "live suite must target a test-marked database").toMatch(/test/i);

  BASE_URL = testInfo.project.use.baseURL ?? "";
  expect(BASE_URL, "baseURL must be configured").toMatch(/^http:\/\/localhost:\d+$/);
  expect(BASE_URL, "live suite must not reuse the dev server on port 3000").not.toMatch(
    /:3000$/,
  );
});

test.describe("Commercial flow Proposal → Revision → Acceptance → Order", () => {
  test("полный цикл по реальному HTTP", async ({}, testInfo) => {
    // The suffix makes every fixture unique per run, so a second run proves the
    // flow is repeatable instead of reusing state from the first one.
    const suffix = `${Date.now()}-${randomUUID().slice(0, 8)}`;
    const companyName = `E2E Company ${suffix}`;
    const contactName = `E2E Contact ${suffix}`;
    const contactEmail = `e2e-${suffix}@example.com`;
    const proposalTitle = `E2E Внедрение CRM ${suffix}`;

    /** Every created row, so cleanliness can be reported honestly. */
    const created: {
      companyId: string | null;
      contactId: string | null;
      proposalId: string | null;
      revisionId: string | null;
      acceptanceId: string | null;
      orderId: string | null;
    } = {
      companyId: null,
      contactId: null,
      proposalId: null,
      revisionId: null,
      acceptanceId: null,
      orderId: null,
    };

    const admin = await roleContext("ADMIN");
    const manager = await roleContext("MANAGER");
    const operator = await roleContext("OPERATOR");

    try {
      /* ------------------------------------------------------------------ */
      /* Fixtures: a real client, created through the public API            */
      /* ------------------------------------------------------------------ */
      const company = await call(testInfo, "0-company", admin.context, "POST", "/api/companies", {
        name: companyName,
        legalName: `ООО «${companyName}»`,
        inn: "7707083893",
        kpp: "773601001",
      });
      expect(company.status, "POST /api/companies").toBe(201);
      const companyBody = dict(company.envelope.data, "company");
      created.companyId = companyBody.id as string;
      expect(typeof created.companyId).toBe("string");

      const contact = await call(testInfo, "0-contact", admin.context, "POST", "/api/contacts", {
        name: contactName,
        companyId: created.companyId,
        position: "Директор по закупкам",
        email: contactEmail,
      });
      expect(contact.status, "POST /api/contacts").toBe(201);
      const contactBody = dict(dict(contact.envelope.data, "contact.result").contact, "contact");
      created.contactId = contactBody.id as string;
      expect(typeof created.contactId).toBe("string");

      /* ------------------------------------------------------------------ */
      /* 1. Создание Proposal (ADMIN) → 201, номер, редакция #1 в DRAFT     */
      /* ------------------------------------------------------------------ */
      const createPayload = {
        title: proposalTitle,
        description: "Коммерческое предложение E2E",
        companyId: created.companyId,
        contactId: created.contactId,
        currency: "RUB",
        paymentTerms: "Оплата в течение 5 рабочих дней",
        notes: "Внутренние примечания",
        discountType: "PERCENT",
        discountValue: "5",
        taxMode: "EXCLUDED",
        taxRate: "20",
        items: [
          {
            name: "Лицензия BizPilot",
            description: null,
            unit: "шт.",
            quantity: "1",
            unitPrice: "120000",
            discountPercent: "0",
          },
          {
            name: "Внедрение",
            description: "Настройка и обучение",
            unit: "усл.",
            quantity: "2",
            unitPrice: "50000",
            discountPercent: "0",
          },
        ],
      };

      const createdProposal = await call(
        testInfo,
        "1-create-proposal",
        admin.context,
        "POST",
        "/api/proposals",
        createPayload,
      );

      expect(createdProposal.status, "POST /api/proposals").toBe(201);
      expect(createdProposal.envelope.success).toBe(true);
      expectNoLeak(createdProposal.body);

      const proposal = dict(createdProposal.envelope.data, "proposal");
      created.proposalId = proposal.id as string;
      created.revisionId = (dict(proposal.currentRevision, "currentRevision").id as string) ?? null;

      expect(typeof proposal.id, "proposal.id").toBe("string");
      expect(typeof proposal.number, "proposal.number").toBe("string");
      expect(String(proposal.number).length).toBeGreaterThan(0);

      const revision1 = dict(proposal.currentRevision, "currentRevision");
      expect(revision1.revisionNumber, "first revision number").toBe(1);
      expect(revision1.status, "first revision status").toBe("DRAFT");
      expect(proposal.status, "proposal status after creation").toBe("DRAFT");
      expect(revision1.proposalId, "revision belongs to the proposal").toBe(created.proposalId);

      // Server-side totals, computed from items: 220000 - 5% = 209000, +20% VAT.
      const createdTotals = {
        subtotal: money(revision1.subtotalAmount, "subtotalAmount"),
        discount: money(revision1.discountAmount, "discountAmount"),
        tax: money(revision1.taxAmount, "taxAmount"),
        total: money(revision1.totalAmount, "totalAmount"),
      };
      expect(Number(createdTotals.subtotal)).toBeCloseTo(220000, 2);
      expect(Number(createdTotals.discount)).toBeCloseTo(11000, 2);
      expect(Number(createdTotals.total)).toBeCloseTo(250800, 2);

      /* ------------------------------------------------------------------ */
      /* 2. Получение Proposal → 200, та же сущность и редакция             */
      /* ------------------------------------------------------------------ */
      const fetched = await call(
        testInfo,
        "2-get-proposal",
        admin.context,
        "GET",
        `/api/proposals/${created.proposalId}`,
      );

      expect(fetched.status, "GET /api/proposals/:id").toBe(200);
      const fetchedProposal = dict(fetched.envelope.data, "fetched proposal");
      expect(fetchedProposal.id).toBe(created.proposalId);
      expect(fetchedProposal.number).toBe(proposal.number);
      expect(fetchedProposal.title).toBe(proposalTitle);
      expect(dict(fetchedProposal.currentRevision, "fetched currentRevision").id).toBe(
        created.revisionId,
      );
      expect(dict(fetchedProposal.currentRevision, "fetched currentRevision").status).toBe(
        "DRAFT",
      );

      /* ------------------------------------------------------------------ */
      /* 3. Выпуск Revision → 200, статус ISSUED                            */
      /* ------------------------------------------------------------------ */
      // `issue` accepts no body and must be correlated by Origin only.
      const issueResponse = await admin.context.post(`/api/proposals/${created.proposalId}/issue`, {
        headers: { origin: originOf(BASE_URL) },
        failOnStatusCode: false,
      });
      const issueBody = await readJsonBody(issueResponse);
      await attach(testInfo, "3-issue", "POST", `/api/proposals/${created.proposalId}/issue`, issueResponse, issueBody);

      expect(issueResponse.status(), "POST /api/proposals/:id/issue").toBe(200);
      const issuedEnvelope = expectEnvelope(issueBody);
      expectNoLeak(issueBody);

      const issued = dict(issuedEnvelope.data, "issued revision");
      expect(issued.id, "issued revision id is the same revision").toBe(created.revisionId);
      expect(issued.status, "issued revision status").toBe("ISSUED");
      expect(issued.issuedAt, "issuedAt must be set on issue").toBeTruthy();
      expect(dict(issued.clientSnapshot, "issued clientSnapshot").type).toBe("B2B");

      /* ------------------------------------------------------------------ */
      /* 4. Получение Revision → та же редакция, состав и сумма             */
      /* ------------------------------------------------------------------ */
      const afterIssue = await call(
        testInfo,
        "4-get-proposal-after-issue",
        admin.context,
        "GET",
        `/api/proposals/${created.proposalId}`,
      );

      expect(afterIssue.status, "GET /api/proposals/:id after issue").toBe(200);
      const proposalAfterIssue = dict(afterIssue.envelope.data, "proposal after issue");
      expect(proposalAfterIssue.status, "proposal status after issue").toBe("ISSUED");

      const issuedRevision = dict(proposalAfterIssue.currentRevision, "issued currentRevision");
      expect(issuedRevision.id).toBe(created.revisionId);
      expect(issuedRevision.status).toBe("ISSUED");
      expect(money(issuedRevision.totalAmount, "issued totalAmount")).toBe(createdTotals.total);
      expect(money(issuedRevision.subtotalAmount, "issued subtotalAmount")).toBe(
        createdTotals.subtotal,
      );

      const issuedItems = issuedRevision.items;
      expect(Array.isArray(issuedItems), "issued revision items").toBe(true);
      const issuedItemList = (issuedItems as unknown[]).map((item, index) =>
        dict(item, `issued item ${index}`),
      );
      expect(issuedItemList.length, "issued revision keeps all positions").toBe(2);
      expect(issuedItemList.map((item) => item.name)).toEqual([
        "Лицензия BizPilot",
        "Внедрение",
      ]);

      // The snapshot frozen at issue time is the source of the order client.
      const issueSnapshot = dict(issuedRevision.clientSnapshot, "issued snapshot");
      expect(dict(issueSnapshot.company, "snapshot.company").name).toBe(companyName);
      expect(dict(issueSnapshot.contact, "snapshot.contact").name).toBe(contactName);

      /* ------------------------------------------------------------------ */
      /* 5. Acceptance → 201, есть id принятия                              */
      /* ------------------------------------------------------------------ */
      const acceptance = await call(
        testInfo,
        "5-accept",
        admin.context,
        "POST",
        `/api/proposals/${created.proposalId}/accept`,
        { revisionId: created.revisionId, method: "EMAIL" },
      );

      expect(acceptance.status, "POST /api/proposals/:id/accept").toBe(201);
      expectNoLeak(acceptance.body);

      const acceptanceBody = dict(acceptance.envelope.data, "acceptance");
      created.acceptanceId = acceptanceBody.id as string;
      expect(typeof created.acceptanceId, "acceptance.id").toBe("string");
      expect(acceptanceBody.revisionId, "acceptance.revisionId").toBe(created.revisionId);
      expect(acceptanceBody.method, "acceptance.method").toBe("EMAIL");

      /* ------------------------------------------------------------------ */
      /* 6. Состояние Proposal → ACCEPTED, текущая редакция ACCEPTED        */
      /* ------------------------------------------------------------------ */
      const afterAccept = await call(
        testInfo,
        "6-get-proposal-after-accept",
        admin.context,
        "GET",
        `/api/proposals/${created.proposalId}`,
      );

      expect(afterAccept.status, "GET /api/proposals/:id after accept").toBe(200);
      const acceptedProposal = dict(afterAccept.envelope.data, "accepted proposal");
      expect(acceptedProposal.status, "proposal status == ACCEPTED").toBe("ACCEPTED");

      const acceptedRevision = dict(
        acceptedProposal.currentRevision,
        "accepted currentRevision",
      );
      expect(acceptedRevision.id).toBe(created.revisionId);
      expect(acceptedRevision.status, "current revision status == ACCEPTED").toBe("ACCEPTED");
      expect(
        dict(acceptedRevision.acceptance, "currentRevision.acceptance").id,
        "revision carries its acceptance",
      ).toBe(created.acceptanceId);
      expect(money(acceptedRevision.totalAmount, "accepted totalAmount")).toBe(
        createdTotals.total,
      );

      /* ------------------------------------------------------------------ */
      /* 11a. Повторный accept → 409, состояние не меняется                 */
      /* ------------------------------------------------------------------ */
      const repeatAccept = await call(
        testInfo,
        "6b-repeat-accept",
        admin.context,
        "POST",
        `/api/proposals/${created.proposalId}/accept`,
        { revisionId: created.revisionId, method: "EMAIL" },
      );

      expect(repeatAccept.status, "repeat accept must conflict").toBe(409);
      expect(repeatAccept.envelope.success).toBe(false);
      expect(repeatAccept.envelope.error?.code).toBe("CONFLICT");
      expectNoLeak(repeatAccept.body);

      // The proposal must be byte-identical to the accepted snapshot above.
      const afterRepeatAccept = await call(
        testInfo,
        "6c-get-proposal-after-repeat-accept",
        admin.context,
        "GET",
        `/api/proposals/${created.proposalId}`,
      );
      expect(afterRepeatAccept.status).toBe(200);
      expect(
        JSON.stringify(afterRepeatAccept.envelope.data),
        "a rejected duplicate acceptance must not mutate the proposal",
      ).toBe(JSON.stringify(afterAccept.envelope.data));

      /* ------------------------------------------------------------------ */
      /* 7. Создание Order → 201, id/number, NEW/UNPAID                     */
      /* ------------------------------------------------------------------ */
      const order = await call(testInfo, "7-create-order", admin.context, "POST", "/api/orders", {
        proposalId: created.proposalId,
        revisionId: created.revisionId,
      });

      expect(order.status, "POST /api/orders").toBe(201);
      expectNoLeak(order.body);

      const orderBody = dict(order.envelope.data, "order");
      created.orderId = orderBody.id as string;
      expect(typeof created.orderId, "order.id").toBe("string");
      expect(typeof orderBody.number, "order.number").toBe("string");
      expect(String(orderBody.number).length).toBeGreaterThan(0);
      expect(orderBody.status, "order.status").toBe("NEW");
      expect(orderBody.paymentStatus, "order.paymentStatus").toBe("UNPAID");
      expect(money(orderBody.totalAmount, "order.totalAmount")).toBe(createdTotals.total);
      expect(money(orderBody.outstandingAmount, "order.outstandingAmount")).toBe(
        createdTotals.total,
      );

      /* ------------------------------------------------------------------ */
      /* 8. Получение Order → link и суммы совпадают с принятой редакцией    */
      /* ------------------------------------------------------------------ */
      const fetchedOrder = await call(
        testInfo,
        "8-get-order",
        admin.context,
        "GET",
        `/api/orders/${created.orderId}`,
      );

      expect(fetchedOrder.status, "GET /api/orders/:id").toBe(200);
      const orderDetail = dict(fetchedOrder.envelope.data, "order detail");

      expect(orderDetail.id).toBe(created.orderId);
      expect(dict(orderDetail.proposal, "order.proposal").id, "order.proposal.id").toBe(
        created.proposalId,
      );
      expect(dict(orderDetail.proposal, "order.proposal").number).toBe(proposal.number);
      expect(
        dict(orderDetail.revision, "order.revision").id,
        "acceptedRevisionId must equal the accepted revision",
      ).toBe(created.revisionId);
      expect(dict(orderDetail.revision, "order.revision").status).toBe("ACCEPTED");
      expect(dict(orderDetail.acceptance, "order.acceptance").id).toBe(created.acceptanceId);

      expect(money(orderDetail.totalAmount, "order detail totalAmount")).toBe(createdTotals.total);
      expect(money(orderDetail.subtotalAmount, "order detail subtotalAmount")).toBe(
        createdTotals.subtotal,
      );
      expect(money(orderDetail.taxAmount, "order detail taxAmount")).toBe(createdTotals.tax);
      expect(money(orderDetail.discountAmount, "order detail discountAmount")).toBe(
        createdTotals.discount,
      );
      expect(orderDetail.currency).toBe("RUB");
      expect(orderDetail.status).toBe("NEW");
      expect(orderDetail.paymentStatus).toBe("UNPAID");
      expect(orderDetail.dueDate, "dueDate is not set on conversion").toBeNull();
      expect(money(orderDetail.paidAmount, "paidAmount")).toBe("0");

      const orderItems = orderDetail.items;
      expect(Array.isArray(orderItems), "order.items").toBe(true);
      const orderItemList = (orderItems as unknown[]).map((item, index) =>
        dict(item, `order item ${index}`),
      );
      expect(orderItemList.length, "order copies every revision position").toBe(2);
      expect(orderItemList.map((item) => item.name)).toEqual(
        issuedItemList.map((item) => item.name),
      );
      expect(orderItemList.map((item) => money(item.lineTotal, "lineTotal"))).toEqual(
        issuedItemList.map((item) => money(item.lineTotal, "lineTotal")),
      );
      for (const item of orderItemList) {
        expect(
          dict(orderDetail.paymentSummary, "paymentSummary").paymentStatus,
          "payment summary mirrors the order",
        ).toBe("UNPAID");
        expect(item.orderId ?? created.orderId).toBe(created.orderId);
      }

      /* ------------------------------------------------------------------ */
      /* 10. Customer snapshot идентичен снимку принятой редакции           */
      /* ------------------------------------------------------------------ */
      const orderSnapshot = dict(orderDetail.clientSnapshot, "order.clientSnapshot");
      expect(orderSnapshot.type, "snapshot type").toBe(issueSnapshot.type);

      const orderCompany = dict(orderSnapshot.company, "order snapshot.company");
      const revisionCompany = dict(issueSnapshot.company, "revision snapshot.company");
      expect(orderCompany.name, "clientSnapshot.company.name").toBe(revisionCompany.name);
      expect(orderCompany.name).toBe(companyName);
      expect(orderCompany.inn).toBe(revisionCompany.inn);
      expect(orderCompany.legalName).toBe(revisionCompany.legalName);
      expect(orderCompany.kpp).toBe(revisionCompany.kpp);

      const orderContact = dict(orderSnapshot.contact, "order snapshot.contact");
      const revisionContact = dict(issueSnapshot.contact, "revision snapshot.contact");
      expect(orderContact.name, "clientSnapshot.contact.name").toBe(revisionContact.name);
      expect(orderContact.name).toBe(contactName);
      expect(orderContact.email).toBe(revisionContact.email);
      expect(orderContact.position).toBe(revisionContact.position);

      // §10.3: snapshot identifiers are never echoed on the order document.
      expect(orderCompany.id, "snapshot company id must not be exposed").toBeUndefined();
      expect(orderContact.id, "snapshot contact id must not be exposed").toBeUndefined();

      /* ------------------------------------------------------------------ */
      /* 9. Workspace / RBAC ownership                                      */
      /* ------------------------------------------------------------------ */
      const operatorOrder = await call(
        testInfo,
        "9-operator-get-order",
        operator.context,
        "GET",
        `/api/orders/${created.orderId}`,
      );
      expect(operatorOrder.status, "OPERATOR GET /api/orders/:id").toBe(403);
      expect(operatorOrder.envelope.error?.code).toBe("FORBIDDEN");
      expectNoLeak(operatorOrder.body);
      // No order field may leak through a forbidden response.
      expect(JSON.stringify(operatorOrder.body)).not.toContain(created.orderId!);
      expect(JSON.stringify(operatorOrder.body)).not.toContain(String(orderBody.number));

      const operatorPostOrder = await call(
        testInfo,
        "9-operator-post-order",
        operator.context,
        "POST",
        "/api/orders",
        { proposalId: created.proposalId, revisionId: created.revisionId },
      );
      expect(operatorPostOrder.status, "OPERATOR POST /api/orders").toBe(403);
      expect(operatorPostOrder.envelope.error?.code).toBe("FORBIDDEN");

      const managerOrder = await call(
        testInfo,
        "9-manager-get-order",
        manager.context,
        "GET",
        `/api/orders/${created.orderId}`,
      );
      expect(managerOrder.status, "MANAGER GET /api/orders/:id (same workspace)").toBe(200);
      expect(dict(managerOrder.envelope.data, "manager order").id).toBe(created.orderId);

      // Cross-workspace isolation is owned by tests/http-live/security.spec.ts
      // (section B) because a second workspace cannot be created through the
      // public API without seeding. Recorded here instead of inventing data.

      /* ------------------------------------------------------------------ */
      /* 11. Повторное создание Order → 409, ровно один заказ                */
      /* ------------------------------------------------------------------ */
      const repeatOrder = await call(
        testInfo,
        "11-repeat-order",
        admin.context,
        "POST",
        "/api/orders",
        { proposalId: created.proposalId, revisionId: created.revisionId },
      );
      expect(repeatOrder.status, "duplicate POST /api/orders").toBe(409);
      expect(repeatOrder.envelope.success).toBe(false);
      expect(repeatOrder.envelope.error?.code).toBe("CONFLICT");
      expectNoLeak(repeatOrder.body);

      /* ------------------------------------------------------------------ */
      /* 12. Ровно один заказ на редакцию (только чтение через API)          */
      /* ------------------------------------------------------------------ */
      // The order list has no proposalId filter, so the count is proven through
      // the unique order number and the proposal relation — never through
      // direct SQL.
      const ordersList = await call(
        testInfo,
        "12-order-list",
        admin.context,
        "GET",
        `/api/orders?search=${encodeURIComponent(String(orderBody.number))}&limit=100`,
      );
      expect(ordersList.status, "GET /api/orders?search=<number>").toBe(200);

      const numberMatches = listItems(ordersList.envelope.data, "orders list").filter(
        (item) => item.number === orderBody.number,
      );
      expect(numberMatches.length, "exactly one order carries this number").toBe(1);
      expect(numberMatches[0]?.id).toBe(created.orderId);

      // The proposal detail exposes its orders only to ADMIN/MANAGER.
      const proposalOrders = await call(
        testInfo,
        "12-proposal-orders",
        admin.context,
        "GET",
        `/api/proposals/${created.proposalId}`,
      );
      expect(proposalOrders.status).toBe(200);

      const proposalOrdersValue = dict(proposalOrders.envelope.data, "proposal").orders;
      expect(Array.isArray(proposalOrdersValue), "proposal.orders is an array for ADMIN").toBe(
        true,
      );
      const linkedOrders = (proposalOrdersValue as unknown[]).map((item, index) =>
        dict(item, `proposal.orders[${index}]`),
      );
      expect(linkedOrders.length, "exactly one order for the accepted revision").toBe(1);
      expect(linkedOrders[0]?.id).toBe(created.orderId);

      const acceptedRevisionOrder = dict(
        dict(dict(proposalOrders.envelope.data, "proposal").currentRevision, "currentRevision")
          .order,
        "currentRevision.order",
      );
      expect(acceptedRevisionOrder.id, "revision.order points at the created order").toBe(
        created.orderId,
      );

      // OPERATOR must not even see the order relation on the proposal.
      const operatorProposal = await call(
        testInfo,
        "12-operator-proposal",
        operator.context,
        "GET",
        `/api/proposals/${created.proposalId}`,
      );
      expect(operatorProposal.status, "OPERATOR GET /api/proposals/:id").toBe(200);
      const operatorProposalBody = dict(operatorProposal.envelope.data, "operator proposal");
      expect("orders" in operatorProposalBody, "orders relation is hidden from OPERATOR").toBe(
        false,
      );
      expect(
        "order" in dict(operatorProposalBody.currentRevision, "operator currentRevision"),
        "order summary is hidden from OPERATOR",
      ).toBe(false);
      expect(JSON.stringify(operatorProposalBody)).not.toContain(created.orderId!);

      /* ------------------------------------------------------------------ */
      /* Extra: a new revision is refused once an order exists              */
      /* ------------------------------------------------------------------ */
      const revisionAfterOrder = await call(
        testInfo,
        "13-revision-after-order",
        admin.context,
        "POST",
        `/api/proposals/${created.proposalId}/revisions`,
      );
      expect(revisionAfterOrder.status, "POST /revisions after an order").toBe(409);
      expect(revisionAfterOrder.envelope.error?.code).toBe("CONFLICT");
    } finally {
      /* ------------------------------------------------------------------ */
      /* Cleanup: only endpoints that actually exist are used.              */
      /* Proposal, revision, acceptance and order have no public DELETE, so  */
      /* those rows intentionally remain in bizpilot_test and are reported.  */
      /* ------------------------------------------------------------------ */
      const cleanup: Record<string, number | string> = {};

      const deleteContact = created.contactId
        ? await admin.context.delete(`/api/contacts/${created.contactId}`, {
            headers: { origin: originOf(BASE_URL) },
            failOnStatusCode: false,
          })
        : null;
      if (deleteContact) {
        cleanup["DELETE /api/contacts/:id"] = deleteContact.status();
      }

      await Promise.all([admin.dispose(), manager.dispose(), operator.dispose()]);

      await testInfo.attach("cleanup", {
        body: JSON.stringify({ created, deleteStatuses: cleanup }, null, 2),
        contentType: "application/json",
      });
    }
  });
});
