import "server-only";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  Building2,
  CalendarClock,
  FileText,
  History,
  Landmark,
  Mail,
  MapPin,
  Phone,
  ReceiptText,
  ShieldAlert,
  ShoppingBag,
  Undo2,
  User,
  Wallet,
} from "lucide-react";
import { getOrder } from "@/services/order.service";
import { getOrderFinance, type OrderFinanceResult } from "@/services/payment.service";
import { requireUser } from "@/lib/auth/session";
import {
  canManageOrders,
  canRecordPayment,
  canRecordRefund,
  canViewFinanceAnalytics,
} from "@/lib/auth/roles";
import {
  ACCEPTANCE_METHOD_LABELS,
  FINANCIAL_EVENT_TYPE_LABELS,
  PAYMENT_METHOD_LABELS,
  formatDate,
  formatDateTime,
  formatQuantity,
} from "@/lib/utils/labels";
import { formatMoney } from "@/lib/utils/money";
import { PageHeader } from "@/components/layout/page-header";
import { OrderDetailActions } from "@/components/orders/order-detail-actions";
import {
  OrderFinanceActions,
  type RefundablePaymentOption,
} from "@/components/orders/order-finance-actions";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { StatusBadge } from "@/components/ui/status-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";

const ACTIVITY_ACTION_LABELS: Record<string, string> = {
  "order.created_from_proposal": "Заказ создан из принятого КП",
  "order.status_changed": "Статус заказа изменён",
  "order.due_date_changed": "Срок выполнения изменён",
};

export const metadata = { title: "Заказ" };

function isOverdue(dueDate: Date | null, status: string): boolean {
  if (!dueDate || status === "COMPLETED" || status === "CANCELLED") {
    return false;
  }

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  return new Date(dueDate).getTime() < today.getTime();
}

export default async function OrderDetailPage({
  params,
}: Readonly<{ params: Promise<{ id: string }> }>) {
  const { id } = await params;
  const user = await requireUser();

  if (!canManageOrders(user.role)) {
    return (
      <div className="space-y-5">
        <PageHeader
          eyebrow="Commercial order"
          title="Заказ"
          description="Исполнение принятого коммерческого предложения."
        />
        <Alert variant="warning">
          <ShieldAlert className="h-4 w-4" aria-hidden="true" />
          <AlertTitle>Недостаточно прав</AlertTitle>
          <AlertDescription>
            Заказы доступны только менеджерам и администраторам рабочего пространства.
          </AlertDescription>
        </Alert>
      </div>
    );
  }

  const order = await getOrder(user, id);

  if (!order) {
    notFound();
  }

  const clientName =
    order.company?.name ??
    order.contact?.name ??
    order.clientSnapshot.company?.name ??
    order.clientSnapshot.contact?.name ??
    "Клиент не указан";
  const overdue = isOverdue(order.dueDate, order.status);
  const taxLabel =
    order.taxMode === "INCLUDED"
      ? "Налог включён в сумму"
      : order.taxMode === "EXCLUDED"
        ? "Налог сверх суммы"
        : "Налог";
  const canManage = canManageOrders(user.role);
  const canFinance = canViewFinanceAnalytics(user.role);

  // Finance data is only loaded for roles allowed to see it; OPERATOR omits the
  // whole financial block instead of receiving a partial or empty view.
  let finance: OrderFinanceResult | null = null;

  if (canFinance) {
    try {
      finance = await getOrderFinance(user, order.id);
    } catch {
      finance = null;
    }
  }

  const refundablePayments: RefundablePaymentOption[] = (finance?.payments ?? [])
    .map((payment) => ({
      id: payment.id,
      amount: payment.amount.toString(),
      currency: payment.currency,
      paidAt: payment.paidAt.toISOString(),
      method: payment.method,
      refundableAmount: payment.amount.minus(payment.refundedAmount).toString(),
    }))
    .filter((payment) => Number(payment.refundableAmount) > 0);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Commercial order"
        title={`${order.number} · ${order.title}`}
        description={clientName}
        actions={
          <div className="flex flex-col items-stretch gap-2 sm:flex-row sm:flex-wrap sm:items-center">
            <OrderDetailActions
              orderId={order.id}
              orderNumber={order.number}
              status={order.status}
              dueDate={order.dueDate ? order.dueDate.toISOString().slice(0, 10) : null}
              canManage={canManage}
            />
            {finance ? (
              <OrderFinanceActions
                orderId={order.id}
                orderNumber={order.number}
                currency={finance.order.currency}
                outstandingAmount={finance.order.outstandingAmount.toString()}
                canRecordPayment={canRecordPayment(user.role)}
                canRecordRefund={canRecordRefund(user.role)}
                refundablePayments={refundablePayments}
              />
            ) : null}
          </div>
        }
      />

      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge kind="order" value={order.status} />
        <StatusBadge kind="payment" value={order.paymentStatus} />
        <span className="inline-flex items-center gap-1.5 rounded-full border border-border/70 bg-muted/40 px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
          <CalendarClock className="h-3 w-3" aria-hidden="true" />
          {order.dueDate && overdue
            ? `Срок истёк ${formatDate(order.dueDate)}`
            : order.dueDate
              ? `Срок ${formatDate(order.dueDate)}`
              : "Срок не указан"}
        </span>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-border/70 bg-muted/40 px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
          <ShoppingBag className="h-3 w-3" aria-hidden="true" />
          {order.paymentSummary.paymentStatus === "PAID"
            ? "Оплачен"
            : `Остаток ${formatMoney(order.outstandingAmount, order.currency)}`}
        </span>
        <Link
          href="/orders"
          className="ml-auto inline-flex items-center gap-1.5 text-[12px] font-medium text-muted-foreground transition-colors hover:text-primary"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          К списку заказов
        </Link>
      </div>

      {!order.proposal || !order.revision ? (
        <Alert variant="warning">
          <AlertTriangle className="h-4 w-4" aria-hidden="true" />
          <AlertTitle>Исходное предложение недоступно</AlertTitle>
          <AlertDescription>
            Связь с предложением или принятой редакцией не подтверждена в текущем
            рабочем пространстве. Снимок заказа сохранён без изменений.
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_23rem]">
        <div className="space-y-4">
          <Card>
            <CardHeader className="flex-row items-center justify-between space-y-0 pb-4">
              <div className="flex items-center gap-2.5">
                <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
                  <ShoppingBag className="h-4 w-4" aria-hidden="true" />
                </span>
                <div>
                  <CardTitle>Состав заказа</CardTitle>
                  <p className="mt-0.5 text-[11px] text-muted-foreground">
                    Снимок позиций принятой редакции без изменений
                  </p>
                </div>
              </div>
              <span className="text-[11px] font-medium text-muted-foreground">
                {order.items.length} позиций
              </span>
            </CardHeader>
            <CardContent className="space-y-4">
              {order.description ? (
                <div className="rounded-xl border border-border/60 bg-muted/25 p-3.5">
                  <p className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-muted-foreground">
                    {order.description}
                  </p>
                </div>
              ) : null}

              <div className="overflow-x-auto rounded-xl border border-border/70">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-10 text-center">№</TableHead>
                      <TableHead className="min-w-[12rem]">Наименование</TableHead>
                      <TableHead className="text-center">Ед.</TableHead>
                      <TableHead className="text-right">Кол-во</TableHead>
                      <TableHead className="text-right">Цена</TableHead>
                      <TableHead className="text-right">Скидка</TableHead>
                      <TableHead className="text-right">Сумма</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {order.items.map((item) => (
                      <TableRow key={item.id}>
                        <TableCell className="text-center text-[12px] text-muted-foreground">
                          {item.position}
                        </TableCell>
                        <TableCell>
                          <p className="text-[13px] font-medium text-ink">{item.name}</p>
                          {item.description ? (
                            <p className="mt-0.5 whitespace-pre-wrap break-words text-[11px] text-muted-foreground">
                              {item.description}
                            </p>
                          ) : null}
                        </TableCell>
                        <TableCell className="text-center text-[12px] text-muted-foreground">
                          {item.unit}
                        </TableCell>
                        <TableCell className="text-right text-[12px] tabular-nums text-muted-foreground">
                          {formatQuantity(item.quantity)}
                        </TableCell>
                        <TableCell className="text-right text-[12px] tabular-nums text-muted-foreground">
                          {formatMoney(item.unitPrice, order.currency)}
                        </TableCell>
                        <TableCell className="text-right text-[12px] tabular-nums text-muted-foreground">
                          {item.discountPercent.isZero()
                            ? "—"
                            : `${formatQuantity(item.discountPercent)}%`}
                        </TableCell>
                        <TableCell className="text-right text-[13px] font-semibold tabular-nums text-ink">
                          {formatMoney(item.lineTotal, order.currency)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>

              <div className="flex justify-end">
                <div className="w-full max-w-sm space-y-2 rounded-xl border border-border/70 bg-muted/20 p-4">
                  <TotalRow
                    label="Подитог позиций"
                    value={formatMoney(order.subtotalAmount, order.currency)}
                  />
                  <TotalRow
                    label="Скидка"
                    value={formatMoney(order.discountAmount, order.currency)}
                  />
                  <TotalRow
                    label={taxLabel}
                    value={formatMoney(order.taxAmount, order.currency)}
                  />
                  <div className="flex items-center justify-between border-t border-border/70 pt-2.5">
                    <span className="text-[13px] font-semibold text-ink">Итого</span>
                    <span className="text-[16px] font-semibold tabular-nums text-primary">
                      {formatMoney(order.totalAmount, order.currency)}
                    </span>
                  </div>
                  <TotalRow
                    label="Оплачено"
                    value={formatMoney(order.paidAmount, order.currency)}
                  />
                  <TotalRow
                    label="Возвращено"
                    value={formatMoney(order.refundedAmount, order.currency)}
                  />
                  <div className="flex items-center justify-between border-t border-border/70 pt-2.5">
                    <span className="text-[12px] font-medium text-muted-foreground">
                      Остаток к оплате
                    </span>
                    <span className="text-[13px] font-semibold tabular-nums text-ink">
                      {formatMoney(order.outstandingAmount, order.currency)}
                    </span>
                  </div>
                </div>
              </div>

              {order.paymentTerms || order.notes ? (
                <div className="grid gap-4 sm:grid-cols-2">
                  {order.paymentTerms ? (
                    <InfoRow label="Условия оплаты">
                      <span className="whitespace-pre-wrap text-muted-foreground">
                        {order.paymentTerms}
                      </span>
                    </InfoRow>
                  ) : null}
                  {order.notes ? (
                    <InfoRow label="Примечания">
                      <span className="whitespace-pre-wrap text-muted-foreground">
                        {order.notes}
                      </span>
                    </InfoRow>
                  ) : null}
                </div>
              ) : null}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex-row items-center gap-2.5 space-y-0 pb-4">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-iris/10 text-iris">
                <FileText className="h-4 w-4" aria-hidden="true" />
              </span>
              <div>
                <CardTitle>Источник заказа</CardTitle>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  Заказ создан только из принятой редакции КП
                </p>
              </div>
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              {order.proposal ? (
                <InfoRow label="Коммерческое предложение">
                  <Link
                    href={`/proposals/${order.proposal.id}`}
                    className="font-medium text-primary hover:underline"
                  >
                    {order.proposal.number} · {order.proposal.title}
                  </Link>
                </InfoRow>
              ) : null}
              {order.proposal && order.revision ? (
                <InfoRow label="Принятая редакция">
                  <Link
                    href={`/proposals/${order.proposal.id}?revision=${order.revision.revisionNumber}`}
                    className="font-medium text-primary hover:underline"
                  >
                    Редакция #{order.revision.revisionNumber}
                  </Link>
                </InfoRow>
              ) : null}
              {order.acceptance ? (
                <>
                  <InfoRow label="Принятие зафиксировано">
                    <span className="text-muted-foreground">
                      {formatDateTime(order.acceptance.acceptedAt)}
                    </span>
                  </InfoRow>
                  <InfoRow label="Способ подтверждения">
                    <span className="text-muted-foreground">
                      {ACCEPTANCE_METHOD_LABELS[order.acceptance.method]}
                    </span>
                  </InfoRow>
                </>
              ) : null}
            </CardContent>
          </Card>

          {finance ? (
            <>
              <OrderFinanceCard finance={finance} />
              <LedgerCard finance={finance} />
            </>
          ) : null}
        </div>

        <aside className="space-y-4 self-start">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle>Сводка</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] text-muted-foreground">Статус заказа</span>
                <StatusBadge kind="order" value={order.status} />
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] text-muted-foreground">Оплата</span>
                <StatusBadge kind="payment" value={order.paymentStatus} />
              </div>
              <InfoRow label="Сумма заказа">
                <span className="font-semibold tabular-nums text-ink">
                  {formatMoney(order.totalAmount, order.currency)}
                </span>
              </InfoRow>
              <InfoRow label="Оплачено / остаток">
                <span className="tabular-nums text-muted-foreground">
                  {formatMoney(order.paidAmount, order.currency)} /{" "}
                  {formatMoney(order.outstandingAmount, order.currency)}
                </span>
              </InfoRow>
              <InfoRow label="Срок выполнения">
                <span
                  className={
                    overdue ? "font-medium text-destructive" : "text-muted-foreground"
                  }
                >
                  {order.dueDate ? formatDate(order.dueDate) : "не указан"}
                </span>
              </InfoRow>
              <InfoRow label="Ответственный">
                <span className="text-muted-foreground">
                  {order.createdBy?.name ?? "—"}
                </span>
              </InfoRow>
              <InfoRow label="Создан">
                <span className="text-muted-foreground">
                  {formatDateTime(order.createdAt)}
                </span>
              </InfoRow>
              <InfoRow label="Обновлён">
                <span className="text-muted-foreground">
                  {formatDateTime(order.updatedAt)}
                </span>
              </InfoRow>
              {order.completedAt ? (
                <InfoRow label="Завершён">
                  <span className="text-muted-foreground">
                    {formatDateTime(order.completedAt)}
                  </span>
                </InfoRow>
              ) : null}
            </CardContent>
          </Card>

          <ClientSnapshotCard snapshot={order.clientSnapshot} />

          <Card>
            <CardHeader className="flex-row items-center justify-between space-y-0 pb-4">
              <div className="flex items-center gap-2.5">
                <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                  <History className="h-4 w-4" aria-hidden="true" />
                </span>
                <div>
                  <CardTitle>История заказа</CardTitle>
                  <p className="mt-0.5 text-[11px] text-muted-foreground">
                    Коммерческие действия по заказу
                  </p>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              {order.activityLogs.length === 0 ? (
                <EmptyRow icon={History} text="История заказа пока пуста." />
              ) : (
                <ul className="space-y-2">
                  {order.activityLogs.map((log) => (
                    <li
                      key={log.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-white/60 px-3 py-2.5"
                    >
                      <span className="text-[12px] font-medium text-ink">
                        {ACTIVITY_ACTION_LABELS[log.action] ?? log.action}
                      </span>
                      <span className="text-[11px] text-muted-foreground">
                        {log.actor?.name ? `${log.actor.name} · ` : ""}
                        {formatDateTime(log.createdAt)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          <Card className="border-primary/[0.12] bg-primary/[0.03]">
            <CardContent className="p-4">
              <div className="flex items-start gap-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white text-primary shadow-soft">
                  <Wallet className="h-4 w-4" aria-hidden="true" />
                </span>
                <div>
                  <p className="text-[12px] font-semibold text-ink">
                    Коммерческий снимок неизменяем
                  </p>
                  <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                    Позиции, суммы и реквизиты клиента скопированы из принятой
                    редакции. Оплаты и возвраты появятся в следующих этапах.
                  </p>
                </div>
              </div>
            </CardContent>
          </Card>
        </aside>
      </div>
    </div>
  );
}

function ClientSnapshotCard({
  snapshot,
}: {
  snapshot: {
    type: string;
    company: {
      name: string;
      legalName: string | null;
      inn: string | null;
      kpp: string | null;
      ogrn: string | null;
      legalAddress: string | null;
      actualAddress: string | null;
      bankName: string | null;
      bik: string | null;
      checkingAccount: string | null;
      correspondentAccount: string | null;
      email: string | null;
      phone: string | null;
    } | null;
    contact: {
      name: string;
      position: string | null;
      inn: string | null;
      address: string | null;
      email: string | null;
      phone: string | null;
    } | null;
  };
}) {
  const company = snapshot.company;
  const contact = snapshot.contact;

  if (!company && !contact) {
    return (
      <Card>
        <CardHeader className="flex-row items-center gap-2.5 space-y-0 pb-4">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-aqua/10 text-aqua">
            <Building2 className="h-4 w-4" aria-hidden="true" />
          </span>
          <CardTitle>Клиент</CardTitle>
        </CardHeader>
        <CardContent>
          <EmptyRow icon={User} text="В заказе не сохранены реквизиты клиента." />
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between space-y-0 pb-4">
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-aqua/10 text-aqua">
            <Building2 className="h-4 w-4" aria-hidden="true" />
          </span>
          <div>
            <CardTitle>Клиент на момент заказа</CardTitle>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              Снимок реквизитов из принятой редакции
            </p>
          </div>
        </div>
        <span className="rounded-full border border-border/70 bg-muted/40 px-2.5 py-1 text-[10px] font-semibold text-muted-foreground">
          {snapshot.type}
        </span>
      </CardHeader>
      <CardContent className="space-y-4">
        {company ? (
          <div className="space-y-2">
            <p className="text-[13px] font-semibold text-ink">{company.name}</p>
            <p className="text-[11px] text-muted-foreground">
              {company.legalName || "Юридическое название не указано"}
            </p>
            <InfoRow label="ИНН / КПП">
              <span className="tabular-nums text-muted-foreground">
                {company.inn || "—"} / {company.kpp || "—"}
              </span>
            </InfoRow>
            {company.legalAddress ? (
              <IconRow icon={MapPin} label="Адрес">
                <span className="text-muted-foreground">{company.legalAddress}</span>
              </IconRow>
            ) : null}
            {company.bankName || company.checkingAccount ? (
              <IconRow icon={Landmark} label="Реквизиты">
                <span className="text-muted-foreground">
                  {[
                    company.bankName,
                    company.bik ? `БИК ${company.bik}` : null,
                    company.checkingAccount ? `р/с ${company.checkingAccount}` : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </IconRow>
            ) : null}
          </div>
        ) : null}

        {contact ? (
          <div className="space-y-2 border-t border-border/60 pt-3">
            <p className="flex items-center gap-1.5 text-[13px] font-semibold text-ink">
              <User className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
              {contact.name}
            </p>
            {contact.position ? (
              <p className="text-[11px] text-muted-foreground">{contact.position}</p>
            ) : null}
            {contact.email ? (
              <IconRow icon={Mail} label="Email">
                <span className="break-all text-muted-foreground">{contact.email}</span>
              </IconRow>
            ) : null}
            {contact.phone ? (
              <IconRow icon={Phone} label="Телефон">
                <span className="text-muted-foreground">{contact.phone}</span>
              </IconRow>
            ) : null}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

function TotalRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between text-[12px]">
      <span className="text-muted-foreground">{label}</span>
      <span className="font-medium tabular-nums text-ink">{value}</span>
    </div>
  );
}

function EmptyRow({
  icon: Icon,
  text,
}: {
  icon: React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  text: string;
}) {
  return (
    <div className="flex items-center gap-3 rounded-xl border border-dashed border-border/80 bg-muted/25 px-4 py-5 text-[13px] text-muted-foreground">
      <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
      {text}
    </div>
  );
}

function InfoRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="text-[12px]">
      <p className="text-[10px] font-medium uppercase tracking-[0.08em] text-muted-foreground">
        {label}
      </p>
      <div className="mt-0.5 break-words">{children}</div>
    </div>
  );
}

function IconRow({
  icon: Icon,
  label,
  children,
}: {
  icon: React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-start gap-2.5">
      <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <div className="min-w-0 text-[12px]">
        <p className="text-[10px] font-medium uppercase tracking-[0.08em] text-muted-foreground">
          {label}
        </p>
        <div className="mt-0.5 break-words">{children}</div>
      </div>
    </div>
  );
}

function OrderFinanceCard({ finance }: { finance: OrderFinanceResult }) {
  const { order, payments } = finance;

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between space-y-0 pb-4">
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-success/10 text-success">
            <ReceiptText className="h-4 w-4" aria-hidden="true" />
          </span>
          <div>
            <CardTitle>Финансы заказа</CardTitle>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              Платежи и возвраты, зафиксированные в системе
            </p>
          </div>
        </div>
        <StatusBadge kind="payment" value={order.paymentStatus} />
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <FinanceMetric
            label="Сумма заказа"
            value={formatMoney(order.totalAmount, order.currency)}
          />
          <FinanceMetric
            label="Оплачено"
            value={formatMoney(order.paidAmount, order.currency)}
            tone="success"
          />
          <FinanceMetric
            label="Возвращено"
            value={formatMoney(order.refundedAmount, order.currency)}
            tone={order.refundedAmount.isZero() ? undefined : "violet"}
          />
          <FinanceMetric
            label="Остаток к оплате"
            value={formatMoney(order.outstandingAmount, order.currency)}
            tone={order.outstandingAmount.isZero() ? "success" : "warning"}
          />
        </div>

        {payments.length === 0 ? (
          <EmptyRow icon={Wallet} text="Платежи по заказу ещё не зарегистрированы." />
        ) : (
          <div className="overflow-x-auto rounded-xl border border-border/70">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="min-w-[10rem]">Дата</TableHead>
                  <TableHead className="text-right">Сумма</TableHead>
                  <TableHead>Способ</TableHead>
                  <TableHead className="min-w-[10rem]">Комментарий</TableHead>
                  <TableHead className="text-right">Возвращено</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {payments.map((payment) => (
                  <TableRow key={payment.id}>
                    <TableCell className="text-[12px] text-muted-foreground">
                      <span className="block">{formatDateTime(payment.paidAt)}</span>
                      {payment.recordedByName ? (
                        <span className="block text-[11px]">
                          {payment.recordedByName}
                        </span>
                      ) : null}
                    </TableCell>
                    <TableCell className="text-right text-[13px] font-semibold tabular-nums text-ink">
                      {formatMoney(payment.amount, payment.currency)}
                    </TableCell>
                    <TableCell className="text-[12px] text-muted-foreground">
                      {PAYMENT_METHOD_LABELS[payment.method]}
                    </TableCell>
                    <TableCell className="max-w-[18rem] text-[12px] text-muted-foreground">
                      {payment.comment ? (
                        <span className="whitespace-pre-wrap break-words">
                          {payment.comment}
                        </span>
                      ) : (
                        "—"
                      )}
                      {payment.refunds.length > 0 ? (
                        <ul className="mt-1.5 space-y-1">
                          {payment.refunds.map((refund) => (
                            <li
                              key={refund.id}
                              className="rounded-lg border border-violet/25 bg-violet/[0.06] px-2 py-1 text-[11px] text-ink"
                            >
                              Возврат {formatMoney(refund.amount, refund.currency)} ·{" "}
                              {refund.reason} · {formatDate(refund.refundedAt)}
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </TableCell>
                    <TableCell className="text-right text-[12px] tabular-nums">
                      {payment.refundedAmount.isZero() ? (
                        <span className="text-muted-foreground">—</span>
                      ) : (
                        <span className="font-medium text-violet">
                          {formatMoney(payment.refundedAmount, payment.currency)}
                        </span>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function LedgerCard({ finance }: { finance: OrderFinanceResult }) {
  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between space-y-0 pb-4">
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-iris/10 text-iris">
            <History className="h-4 w-4" aria-hidden="true" />
          </span>
          <div>
            <CardTitle>Финансовый реестр</CardTitle>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              Хронология платежей и возвратов с остатком после операции
            </p>
          </div>
        </div>
        <span className="text-[11px] font-medium text-muted-foreground">
          {finance.ledger.length} операций
        </span>
      </CardHeader>
      <CardContent>
        {finance.ledger.length === 0 ? (
          <EmptyRow icon={History} text="Финансовых операций пока нет." />
        ) : (
          <ol className="relative space-y-3 border-l border-border/70 pl-5">
            {finance.ledger.map((event) => {
              const isRefund = event.eventType === "REFUND_RECORDED";

              return (
                <li key={event.id} className="relative">
                  <span
                    className={
                      isRefund
                        ? "absolute -left-[1.6rem] top-1.5 flex h-5 w-5 items-center justify-center rounded-full border border-violet/30 bg-white text-violet"
                        : "absolute -left-[1.6rem] top-1.5 flex h-5 w-5 items-center justify-center rounded-full border border-success/30 bg-white text-success"
                    }
                    aria-hidden="true"
                  >
                    {isRefund ? (
                      <Undo2 className="h-3 w-3" />
                    ) : (
                      <ReceiptText className="h-3 w-3" />
                    )}
                  </span>
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-[12px] font-semibold text-ink">
                        {FINANCIAL_EVENT_TYPE_LABELS[event.eventType]} ·{" "}
                        <span
                          className={
                            isRefund
                              ? "tabular-nums text-violet"
                              : "tabular-nums text-success"
                          }
                        >
                          {isRefund ? "−" : "+"}
                          {formatMoney(event.amount, event.currency)}
                        </span>
                      </p>
                      <p className="mt-0.5 text-[11px] text-muted-foreground">
                        {formatDateTime(event.occurredAt)}
                        {event.actorName ? ` · ${event.actorName}` : ""}
                      </p>
                    </div>
                    <div className="text-right text-[11px] leading-relaxed text-muted-foreground">
                      <span className="block">
                        Оплачено{" "}
                        <span className="tabular-nums text-ink">
                          {formatMoney(event.balanceAfterPaid, event.currency)}
                        </span>
                      </span>
                      <span className="block">
                        Остаток{" "}
                        <span className="tabular-nums text-ink">
                          {formatMoney(event.balanceAfterOutstanding, event.currency)}
                        </span>
                      </span>
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </CardContent>
    </Card>
  );
}

const FINANCE_METRIC_TONES = {
  success: "text-success",
  warning: "text-warning",
  violet: "text-violet",
} as const;

function FinanceMetric({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone?: keyof typeof FINANCE_METRIC_TONES;
}) {
  return (
    <div className="rounded-xl border border-border/70 bg-muted/20 px-3.5 py-3">
      <p className="text-[10px] font-medium uppercase tracking-[0.08em] text-muted-foreground">
        {label}
      </p>
      <p
        className={
          tone
            ? `mt-1 text-[15px] font-semibold tabular-nums ${FINANCE_METRIC_TONES[tone]}`
            : "mt-1 text-[15px] font-semibold tabular-nums text-ink"
        }
      >
        {value}
      </p>
    </div>
  );
}
