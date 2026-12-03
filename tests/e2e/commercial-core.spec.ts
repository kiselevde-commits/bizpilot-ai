import { expect, test, type APIRequestContext, type APIResponse } from "@playwright/test";
import { login } from "./helpers/auth";

/**
 * Commercial core — full «клиент → КП → заказ → оплата → возврат» path.
 *
 * Everything below goes through the real HTTP API with the cookies produced by
 * the real login form, so session handling, `assertSameOrigin`, the JSON body
 * reader, Zod validation, role guards and the rate limiter are all exercised.
 *
 * The scenario creates its own Company / Contact / Proposal / Order and only
 * ever reads seeded demo rows (the demo users themselves). Nothing is deleted:
 * the data is written to the isolated test database that Playwright starts.
 *
 * Expected money values are written as exact decimal strings. They are derived
 * from `lib/utils/money.ts`:
 *   line  = round(quantity * unitPrice); line −= round(line * discountPercent / 100)
 *   subtotal = Σ line; discount = round(subtotal * percent / 100) for PERCENT
 *   EXCLUDED tax: tax = round(net * rate / 100); total = net + tax
 *   INCLUDED tax: tax = round(net * rate / (100 + rate)); total = net
 */

const STAMP = Date.now().toString(36);

type ApiEnvelope = {
  success?: boolean;
  data?: unknown;
  error?: { code?: string; message?: string } | null;
};

async function readJson<T>(response: APIResponse): Promise<T> {
  const body = (await response.json()) as ApiEnvelope;

  expect(body.success, JSON.stringify(body)).toBe(true);
  expect(body.error).toBeNull();

  return body.data as T;
}

/**
 * Explicit `Origin` + JSON content type. `page.request` shares the browser
 * context cookies, and the Origin header is sent explicitly so the
 * `assertSameOrigin` check never depends on Playwright defaults.
 */
async function sendJson(
  request: APIRequestContext,
  baseURL: string,
  method: "post" | "patch",
  path: string,
  data?: unknown,
): Promise<APIResponse> {
  const headers: Record<string, string> = {
    Origin: baseURL,
    // CSRF: every mutating call below is same-origin JSON.
    "Content-Type": "application/json",
  };

  return method === "post"
    ? request.post(path, { headers, data: JSON.stringify(data ?? {}) })
    : request.patch(path, { headers, data: JSON.stringify(data ?? {}) });
}

function isoDateOffset(days: number): string {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString();
}

type CompanyRow = { id: string; name: string };
// `createContact` returns the row together with optional duplicate candidates.
type ContactCreated = { contact: { id: string; name: string } };

type RevisionRow = {
  id: string;
  proposalId: string;
  revisionNumber: number;
  status: string;
  currency: string;
  clientSnapshot: unknown;
  subtotalAmount: string;
  discountAmount: string;
  taxAmount: string;
  totalAmount: string;
  issuedAt: string | null;
  updatedAt: string;
};

type ProposalRow = {
  id: string;
  number: string;
  status: string;
  currentRevisionId: string | null;
  currentRevision: RevisionRow | null;
};

type OrderCreated = {
  id: string;
  number: string;
  status: string;
  paymentStatus: string;
  currency: string;
  totalAmount: string;
  outstandingAmount: string;
};

type PaymentCreated = {
  payment: { id: string; amount: string; currency: string };
  order: { id: string; totalAmount: string; outstandingAmount: string; paymentStatus: string };
};

type RefundCreated = {
  refund: { id: string; amount: string; currency: string };
  order: {
    totalAmount: string;
    paidAmount: string;
    refundedAmount: string;
    netPaidAmount: string;
    outstandingAmount: string;
    paymentStatus: string;
  };
};

type FinanceSummary = {
  order: {
    id: string;
    totalAmount: string;
    paidAmount: string;
    refundedAmount: string;
    netPaidAmount: string;
    outstandingAmount: string;
    paymentStatus: string;
  };
  payments: Array<{
    id: string;
    amount: string;
    refundedAmount: string;
    refunds: Array<{ id: string; amount: string }>;
  }>;
  refunds: Array<{ id: string; amount: string; reason: string }>;
  ledger: Array<{
    id: string;
    eventType: string;
    amount: string;
    balanceAfterPaid: string;
    balanceAfterOutstanding: string;
  }>;
};

test.describe("Commercial core — сквозной коммерческий путь", () => {
  test("КП → заказ → оплата → возврат с проверкой прав", async ({ page, baseURL }) => {
    test.setTimeout(180_000);

    const origin = baseURL ?? "http://localhost:3000";
    const api = page.request;

    let companyId = "";
    let contactId = "";
    let proposalId = "";
    let revisionId = "";
    let displayNumber = "";
    let orderId = "";
    let orderNumber = "";
    let paymentId = "";
    let orderTotal = "";

    await test.step("ADMIN логинится", async () => {
      await login(page, "ADMIN");
    });

    await test.step("Создаётся организация", async () => {
      const response = await sendJson(api, origin, "post", "/api/companies", {
        name: `E2E Commercial ${STAMP}`,
        legalName: `ООО «E2E Коммерческий ${STAMP}»`,
        inn: "7700000000",
        status: "ACTIVE",
      });

      expect(response.status(), await response.text()).toBe(201);

      const company = await readJson<CompanyRow>(response);
      expect(company.id).toBeTruthy();
      companyId = company.id;
    });

    await test.step("Создаётся контакт, привязанный к организации", async () => {
      const response = await sendJson(api, origin, "post", "/api/contacts", {
        name: `Контакт ${STAMP}`,
        companyId,
        email: `contact-${STAMP}@example.test`,
        status: "ACTIVE",
      });

      expect(response.status(), await response.text()).toBe(201);

      const created = await readJson<ContactCreated>(response);
      const contact = created.contact;
      expect(contact.id).toBeTruthy();
      contactId = contact.id;
    });

    await test.step("Создаётся черновик КП: 2 позиции, скидка 10%, налог 20% сверх суммы", async () => {
      const response = await sendJson(api, origin, "post", "/api/proposals", {
        title: `E2E КП ${STAMP}`,
        companyId,
        contactId,
        currency: "RUB",
        discountType: "PERCENT",
        discountValue: "10",
        taxMode: "EXCLUDED",
        taxRate: "20",
        validUntil: isoDateOffset(30),
        items: [
          // 2 × 10 000,00 = 20 000,00; скидка строки 0 → 20 000,00
          { name: `Позиция А ${STAMP}`, unit: "шт.", quantity: "2", unitPrice: "10000" },
          // 5 × 3 000,00 = 15 000,00; скидка строки 0 → 15 000,00
          { name: `Позиция Б ${STAMP}`, unit: "шт.", quantity: "5", unitPrice: "3000" },
        ],
      });

      expect(response.status(), await response.text()).toBe(201);

      const proposal = await readJson<ProposalRow>(response);
      proposalId = proposal.id;

      expect(proposal.status).toBe("DRAFT");
      expect(proposal.number).toMatch(/^КП-\d{4}-\d{4}$/);
      displayNumber = proposal.number;

      expect(proposal.currentRevision).not.toBeNull();

      const revision = proposal.currentRevision as RevisionRow;

      expect(revision.status).toBe("DRAFT");
      expect(revision.currency).toBe("RUB");
      expect(revision.issuedAt).toBeNull();

      // 20 000,00 + 15 000,00 = 35 000,00
      expect(revision.subtotalAmount).toBe("35000");
      // 10% от 35 000,00 = 3 500,00
      expect(revision.discountAmount).toBe("3500");
      // (35 000,00 − 3 500,00) × 20% = 6 300,00
      expect(revision.taxAmount).toBe("6300");
      // 31 500,00 + 6 300,00 = 37 800,00
      expect(revision.totalAmount).toBe("37800");
    });

    await test.step("Редакция выпускается и становится неизменяемой", async () => {
      const issue = await api.post(`/api/proposals/${proposalId}/issue`, {
        headers: { Origin: origin },
      });

      expect(issue.status(), await issue.text()).toBe(200);

      const issued = await readJson<RevisionRow>(issue);

      revisionId = issued.id;

      expect(issued.status).toBe("ISSUED");
      expect(issued.issuedAt).not.toBeNull();
      expect(issued.totalAmount).toBe("37800");

      // Снимок клиента фиксируется в момент выпуска.
      expect(issued.clientSnapshot).toBeTruthy();

      const snapshot = issued.clientSnapshot as {
        type?: string;
        company?: { name?: string } | null;
        contact?: { name?: string } | null;
      };

      expect(snapshot.type).toBeTruthy();
      expect(snapshot.company?.name).toBe(`E2E Commercial ${STAMP}`);
      expect(snapshot.contact?.name).toBe(`Контакт ${STAMP}`);

      // Повторное редактирование выпущенной редакции отклоняется.
      const edit = await sendJson(
        api,
        origin,
        "patch",
        `/api/proposals/${proposalId}`,
        {
          title: `E2E КП ${STAMP} (правка)`,
          companyId,
          contactId,
          discountType: "PERCENT",
          discountValue: "10",
          taxMode: "EXCLUDED",
          taxRate: "20",
          items: [
            { name: `Позиция А ${STAMP}`, unit: "шт.", quantity: "2", unitPrice: "10000" },
          ],
          expectedUpdatedAt: issued.updatedAt,
        },
      );

      expect(edit.status()).toBe(409);

      const editBody = (await edit.json()) as ApiEnvelope;
      expect(editBody.success).toBe(false);
      expect(editBody.error?.code).toBe("CONFLICT");

      // Снимок и суммы после отклонённой попытки правки не изменились.
      const reread = await api.get(`/api/proposals/${proposalId}`);
      expect(reread.status()).toBe(200);

      const stored = await readJson<ProposalRow>(reread);
      expect(stored.status).toBe("ISSUED");
      expect(stored.currentRevision?.id).toBe(revisionId);
      expect(stored.currentRevision?.status).toBe("ISSUED");
      expect(stored.currentRevision?.totalAmount).toBe("37800");
      expect(stored.currentRevision?.clientSnapshot).toEqual(issued.clientSnapshot);
    });

    await test.step("КП принимается клиентом", async () => {
      const accept = await sendJson(
        api,
        origin,
        "post",
        `/api/proposals/${proposalId}/accept`,
        {
          revisionId,
          acceptedAt: isoDateOffset(0),
          method: "EMAIL",
          comment: `Подтверждено клиентом ${STAMP}`,
        },
      );

      expect(accept.status(), await accept.text()).toBe(201);

      const acceptance = await readJson<{ id: string; method: string }>(accept);
      expect(acceptance.method).toBe("EMAIL");

      const after = await api.get(`/api/proposals/${proposalId}`);
      expect(after.status()).toBe(200);

      const proposal = await readJson<ProposalRow>(after);
      expect(proposal.status).toBe("ACCEPTED");
      expect(proposal.currentRevision?.status).toBe("ACCEPTED");
      expect(proposal.currentRevision?.id).toBe(revisionId);
    });

    await test.step("Принятая редакция превращается в заказ", async () => {
      const convert = await sendJson(api, origin, "post", "/api/orders", {
        proposalId,
        revisionId,
      });

      expect(convert.status(), await convert.text()).toBe(201);

      const order = await readJson<OrderCreated>(convert);

      orderId = order.id;
      orderNumber = order.number;
      orderTotal = order.totalAmount;

      const year = new Date().getFullYear().toString();

      expect(order.number).toMatch(new RegExp(`^ЗК-${year}-\\d{4}$`));
      expect(order.status).toBe("NEW");
      expect(order.paymentStatus).toBe("UNPAID");
      expect(order.currency).toBe("RUB");
      // Заказ копирует суммы принятой редакции без пересчёта.
      expect(order.totalAmount).toBe("37800");
      expect(order.outstandingAmount).toBe("37800");

      // Заказ ссылается на принятую редакцию.
      const detail = await api.get(`/api/orders/${orderId}`);
      expect(detail.status()).toBe(200);

      const stored = await readJson<{
        id: string;
        number: string;
        proposal: { id: string; number: string } | null;
        revision: { id: string; revisionNumber: number; status: string } | null;
        totalAmount: string;
      }>(detail);

      expect(stored.id).toBe(orderId);
      expect(stored.number).toBe(orderNumber);
      expect(stored.proposal?.id).toBe(proposalId);
      expect(stored.proposal?.number).toBe(displayNumber);
      // Заказ ссылается именно на принятую редакцию.
      expect(stored.revision?.id).toBe(revisionId);
      expect(stored.revision?.status).toBe("ACCEPTED");
      expect(stored.totalAmount).toBe("37800");
    });

    await test.step("Платёж на полную сумму закрывает заказ", async () => {
      const payment = await sendJson(
        api,
        origin,
        "post",
        `/api/orders/${orderId}/payments`,
        {
          amount: orderTotal,
          paidAt: isoDateOffset(0),
          method: "BANK_TRANSFER",
          comment: `Оплата по ${orderNumber}`,
        },
      );

      expect(payment.status(), await payment.text()).toBe(201);

      const created = await readJson<PaymentCreated>(payment);

      paymentId = created.payment.id;

      expect(created.payment.amount).toBe("37800");
      expect(created.order.paymentStatus).toBe("PAID");
      expect(created.order.outstandingAmount).toBe("0");

      const detail = await api.get(`/api/orders/${orderId}`);
      expect(detail.status()).toBe(200);

      const stored = await readJson<{
        paymentStatus: string;
        paidAmount: string;
        outstandingAmount: string;
      }>(detail);

      expect(stored.paymentStatus).toBe("PAID");
      expect(stored.paidAmount).toBe("37800");
      expect(stored.outstandingAmount).toBe("0");
    });

    await test.step("Частичный возврат обновляет балансы и реестр", async () => {
      const refund = await sendJson(
        api,
        origin,
        "post",
        `/api/payments/${paymentId}/refunds`,
        {
          amount: "7800",
          reason: `Корректировка объёма ${STAMP}`,
          refundedAt: isoDateOffset(0),
          comment: `Частичный возврат по ${orderNumber}`,
        },
      );

      expect(refund.status(), await refund.text()).toBe(201);

      const created = await readJson<RefundCreated>(refund);

      expect(created.refund.amount).toBe("7800");
      expect(created.order.paidAmount).toBe("37800");
      expect(created.order.refundedAmount).toBe("7800");
      // 37 800,00 − 7 800,00 = 30 000,00
      expect(created.order.netPaidAmount).toBe("30000");
      // 37 800,00 − 30 000,00 = 7 800,00
      expect(created.order.outstandingAmount).toBe("7800");
      expect(created.order.paymentStatus).toBe("PARTIALLY_PAID");

      const finance = await api.get(`/api/orders/${orderId}/finance`);
      expect(finance.status(), await finance.text()).toBe(200);

      const summary = await readJson<FinanceSummary>(finance);

      expect(summary.order.totalAmount).toBe("37800");
      expect(summary.order.paidAmount).toBe("37800");
      expect(summary.order.refundedAmount).toBe("7800");
      expect(summary.order.netPaidAmount).toBe("30000");
      expect(summary.order.outstandingAmount).toBe("7800");
      expect(summary.order.paymentStatus).toBe("PARTIALLY_PAID");

      expect(summary.payments).toHaveLength(1);
      expect(summary.payments[0]?.id).toBe(paymentId);
      expect(summary.payments[0]?.amount).toBe("37800");
      expect(summary.payments[0]?.refundedAmount).toBe("7800");
      expect(summary.payments[0]?.refunds).toHaveLength(1);
      expect(summary.payments[0]?.refunds[0]?.amount).toBe("7800");

      expect(summary.refunds).toHaveLength(1);
      expect(summary.refunds[0]?.reason).toBe(`Корректировка объёма ${STAMP}`);

      // Платёж + возврат в хронологическом реестре.
      expect(summary.ledger).toHaveLength(2);
      expect(summary.ledger.map((event) => event.eventType)).toEqual([
        "PAYMENT_RECORDED",
        "REFUND_RECORDED",
      ]);
      expect(summary.ledger[0]?.amount).toBe("37800");
      expect(summary.ledger[0]?.balanceAfterPaid).toBe("37800");
      expect(summary.ledger[0]?.balanceAfterOutstanding).toBe("0");
      expect(summary.ledger[1]?.amount).toBe("7800");
      expect(summary.ledger[1]?.balanceAfterPaid).toBe("37800");
      expect(summary.ledger[1]?.balanceAfterOutstanding).toBe("7800");
    });

    await test.step("Страница заказа показывает финансовый блок", async () => {
      await page.goto(`/orders/${orderId}`);

      await expect(
        page.getByRole("heading", { level: 1, name: `${orderNumber} · E2E КП ${STAMP}` }),
      ).toBeVisible({ timeout: 30_000 });

      await expect(page.getByText("Финансы заказа")).toBeVisible();
      await expect(page.getByText("Финансовый реестр")).toBeVisible();
      await expect(page.getByText("Возвращено", { exact: true }).first()).toBeVisible();
      await expect(page.getByText("Остаток к оплате").first()).toBeVisible();
    });

    await test.step("MANAGER видит финансовый блок того же заказа", async () => {
      await login(page, "MANAGER");

      const finance = await page.request.get(`/api/orders/${orderId}/finance`);
      expect(finance.status(), await finance.text()).toBe(200);

      const summary = await readJson<FinanceSummary>(finance);
      expect(summary.order.refundedAmount).toBe("7800");
      expect(summary.order.outstandingAmount).toBe("7800");
    });

    await test.step("OPERATOR получает 403 на коммерческих операциях", async () => {
      await login(page, "OPERATOR");

      const operatorApi = page.request;

      const accept = await sendJson(
        operatorApi,
        origin,
        "post",
        `/api/proposals/${proposalId}/accept`,
        { revisionId, method: "EMAIL" },
      );

      expect(accept.status(), await accept.text()).toBe(403);
      expect(((await accept.json()) as ApiEnvelope).error?.code).toBe("FORBIDDEN");

      const order = await sendJson(operatorApi, origin, "post", "/api/orders", {
        proposalId,
        revisionId,
      });

      expect(order.status(), await order.text()).toBe(403);
      expect(((await order.json()) as ApiEnvelope).error?.code).toBe("FORBIDDEN");

      const payment = await sendJson(
        operatorApi,
        origin,
        "post",
        `/api/orders/${orderId}/payments`,
        { amount: "1", paidAt: isoDateOffset(0), method: "CASH" },
      );

      expect(payment.status(), await payment.text()).toBe(403);
      expect(((await payment.json()) as ApiEnvelope).error?.code).toBe("FORBIDDEN");

      const refund = await sendJson(
        operatorApi,
        origin,
        "post",
        `/api/payments/${paymentId}/refunds`,
        { amount: "1", reason: "Проверка прав оператора", refundedAt: isoDateOffset(0) },
      );

      expect(refund.status(), await refund.text()).toBe(403);
      expect(((await refund.json()) as ApiEnvelope).error?.code).toBe("FORBIDDEN");

      // Финансовый отчёт тоже закрыт для OPERATOR.
      const finance = await operatorApi.get(`/api/orders/${orderId}/finance`);
      expect(finance.status(), await finance.text()).toBe(403);

      // Отказы не изменили состояние заказа.
      await login(page, "ADMIN");

      const after = await page.request.get(`/api/orders/${orderId}/finance`);
      expect(after.status()).toBe(200);

      const summary = await readJson<FinanceSummary>(after);
      expect(summary.order.paidAmount).toBe("37800");
      expect(summary.order.refundedAmount).toBe("7800");
      expect(summary.order.outstandingAmount).toBe("7800");
      expect(summary.ledger).toHaveLength(2);
      expect(summary.order.paymentStatus).toBe("PARTIALLY_PAID");
    });

    // Guard against a silently empty run: the created rows must be the ones used.
    expect(companyId).not.toBe("");
    expect(contactId).not.toBe("");
    expect(displayNumber).not.toBe("");
  });
});
