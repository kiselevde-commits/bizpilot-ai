import Link from "next/link";
import {
  ArrowUpRight,
  CalendarClock,
  ReceiptText,
  RotateCcw,
  Search,
  ShieldAlert,
  ShoppingBag,
  SlidersHorizontal,
  Undo2,
  Wallet,
} from "lucide-react";
import { requireUser } from "@/lib/auth/session";
import { canManageOrders, canViewFinanceAnalytics } from "@/lib/auth/roles";
import {
  listOrders,
  orderListQuerySchema,
  type OrderListQuery,
} from "@/services/order.service";
import { getFinanceSummary, type FinanceSummary } from "@/services/payment.service";
import {
  ORDER_STATUS_LABELS,
  PAYMENT_STATUS_LABELS,
  formatDate,
} from "@/lib/utils/labels";
import { formatMoney } from "@/lib/utils/money";
import { ORDER_STATUSES, PAYMENT_STATUSES } from "@/lib/constants";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { StatusBadge } from "@/components/ui/status-badge";
import { DataPagination } from "@/components/ui/data-pagination";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";

export const metadata = { title: "Заказы" };

function isOverdue(dueDate: Date | null, status: string): boolean {
  if (!dueDate || status === "COMPLETED" || status === "CANCELLED") {
    return false;
  }

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  return new Date(dueDate).getTime() < today.getTime();
}

export default async function OrdersPage({
  searchParams,
}: Readonly<{
  searchParams: Promise<{
    page?: string;
    limit?: string;
    search?: string;
    status?: string;
    paymentStatus?: string;
    sort?: string;
  }>;
}>) {
  const user = await requireUser();

  if (!canManageOrders(user.role)) {
    return (
      <div className="space-y-5">
        <PageHeader
          eyebrow="Commercial orders"
          title="Заказы"
          description="Исполнение принятых коммерческих предложений."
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

  const params = await searchParams;

  const parsed = orderListQuerySchema.safeParse({
    page: Number(params.page ?? "1"),
    limit: Number(params.limit ?? "20"),
    search: params.search ?? "",
    sort: params.sort ?? "createdAt:desc",
    status: params.status || undefined,
    paymentStatus: params.paymentStatus || undefined,
  });

  if (!parsed.success) {
    return (
      <div className="space-y-6">
        <PageHeader title="Заказы" description="Исполнение принятых предложений" />
        <Alert variant="destructive">
          Не удалось прочитать параметры списка. Проверьте фильтры и попробуйте снова.
        </Alert>
      </div>
    );
  }

  const page = parsed.data.page;
  const limit = parsed.data.limit;
  const search = parsed.data.search;
  const status = parsed.data.status;
  const paymentStatus = parsed.data.paymentStatus;
  const sort = parsed.data.sort;

  const query: OrderListQuery = {
    page,
    limit,
    search,
    sort,
    status,
    paymentStatus,
  };

  let result;
  try {
    result = await listOrders(user, query);
  } catch {
    return (
      <div className="space-y-6">
        <PageHeader title="Заказы" description="Исполнение принятых предложений" />
        <Alert variant="destructive">
          Не удалось загрузить заказы. Попробуйте позже.
        </Alert>
      </div>
    );
  }

  const hasFilters = Boolean(search || status || paymentStatus);

  // Workspace finance KPIs are only computed for roles allowed to see them.
  let finance: FinanceSummary | null = null;

  if (canViewFinanceAnalytics(user.role)) {
    try {
      finance = await getFinanceSummary(user, {});
    } catch {
      finance = null;
    }
  }

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Commercial orders"
        title="Заказы"
        description="Заказы создаются только из принятых редакций коммерческих предложений."
      />

      {finance ? <FinanceKpiRow summary={finance} /> : null}

      <form
        method="get"
        action="/orders"
        aria-label="Фильтры заказов"
        className="glass-panel rounded-card p-4"
      >
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-[13px] font-semibold text-ink">
            <SlidersHorizontal className="h-4 w-4 text-primary" aria-hidden="true" />
            Поиск по заказам
          </div>
          {hasFilters ? (
            <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-semibold text-primary">
              активен
            </span>
          ) : null}
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-12">
          <div className="flex min-w-0 flex-col gap-1.5 lg:col-span-4">
            <label
              htmlFor="order-search"
              className="text-[11px] font-medium text-muted-foreground"
            >
              Поиск
            </label>
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                id="order-search"
                name="search"
                type="search"
                defaultValue={search}
                placeholder="Номер или название заказа"
                className="pl-9"
              />
            </div>
          </div>

          <div className="flex min-w-0 flex-col gap-1.5 lg:col-span-3">
            <label
              htmlFor="order-status"
              className="text-[11px] font-medium text-muted-foreground"
            >
              Статус
            </label>
            <Select id="order-status" name="status" defaultValue={status ?? ""}>
              <option value="">Все статусы</option>
              {ORDER_STATUSES.map((value) => (
                <option key={value} value={value}>
                  {ORDER_STATUS_LABELS[value]}
                </option>
              ))}
            </Select>
          </div>

          <div className="flex min-w-0 flex-col gap-1.5 lg:col-span-3">
            <label
              htmlFor="order-payment-status"
              className="text-[11px] font-medium text-muted-foreground"
            >
              Оплата
            </label>
            <Select
              id="order-payment-status"
              name="paymentStatus"
              defaultValue={paymentStatus ?? ""}
            >
              <option value="">Все статусы оплаты</option>
              {PAYMENT_STATUSES.map((value) => (
                <option key={value} value={value}>
                  {PAYMENT_STATUS_LABELS[value]}
                </option>
              ))}
            </Select>
          </div>

          <div className="flex items-end gap-2 sm:col-span-2 lg:col-span-12 lg:justify-end">
            <Button type="submit">
              <Search className="h-4 w-4" aria-hidden="true" />
              Применить
            </Button>
            <Button asChild variant="ghost">
              <Link href="/orders">
                <RotateCcw className="h-4 w-4" aria-hidden="true" />
                Сбросить
              </Link>
            </Button>
          </div>
        </div>
      </form>

      <Card className="overflow-hidden">
        <CardHeader className="flex-row items-center justify-between space-y-0 border-b border-border/60 pb-4">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <ShoppingBag className="h-4 w-4" aria-hidden="true" />
            </span>
            <div>
              <CardTitle>Список заказов</CardTitle>
              <p className="mt-0.5 text-[11px] text-muted-foreground">
                {result.pagination.total} заказов в рабочем пространстве
              </p>
            </div>
          </div>
          {hasFilters ? (
            <span className="hidden rounded-full border border-border/70 bg-muted/40 px-2.5 py-1 text-[11px] text-muted-foreground sm:inline-flex">
              Фильтр применён
            </span>
          ) : null}
        </CardHeader>
        <CardContent className="p-0 sm:p-0">
          {result.items.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-3 px-6 py-14 text-center">
              <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/10 text-primary">
                <ReceiptText className="h-5 w-5" aria-hidden="true" />
              </span>
              <div>
                <h2 className="text-[15px] font-semibold">
                  {hasFilters ? "По фильтрам ничего не найдено" : "Заказов пока нет"}
                </h2>
                <p className="mt-1 max-w-sm text-[13px] text-muted-foreground">
                  {hasFilters
                    ? "Измените условия поиска или сбросьте фильтры."
                    : "Заказ можно создать из принятой редакции коммерческого предложения."}
                </p>
              </div>
              <Link
                href={hasFilters ? "/orders" : "/proposals"}
                className="mt-1 text-[13px] font-medium text-primary hover:underline"
              >
                {hasFilters ? "Сбросить фильтры" : "Перейти к предложениям"}
              </Link>
            </div>
          ) : (
            <>
              <div className="hidden md:block">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="min-w-[15rem] pl-5">Заказ</TableHead>
                      <TableHead>Клиент</TableHead>
                      <TableHead>Статус</TableHead>
                      <TableHead>Оплата</TableHead>
                      <TableHead className="text-right">Сумма</TableHead>
                      <TableHead className="text-right">Оплачено / остаток</TableHead>
                      <TableHead>Срок</TableHead>
                      <TableHead className="pr-5 text-right">Действия</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {result.items.map((order) => {
                      const clientName =
                        order.company?.name ??
                        order.contact?.name ??
                        order.clientSnapshot.company?.name ??
                        order.clientSnapshot.contact?.name ??
                        "Клиент не указан";
                      const overdue = isOverdue(order.dueDate, order.status);

                      return (
                        <TableRow key={order.id} className="group">
                          <TableCell className="pl-5">
                            <div className="min-w-0">
                              <Link
                                href={`/orders/${order.id}`}
                                className="block max-w-[20rem] truncate font-semibold text-ink transition-colors group-hover:text-primary"
                              >
                                {order.number} · {order.title}
                              </Link>
                              <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
                                Создан {formatDate(order.createdAt)}
                                {order.proposal ? ` · ${order.proposal.number}` : ""}
                              </span>
                            </div>
                          </TableCell>
                          <TableCell>
                            <p className="max-w-[12rem] truncate text-[13px] font-medium text-ink">
                              {clientName}
                            </p>
                          </TableCell>
                          <TableCell>
                            <StatusBadge kind="order" value={order.status} />
                          </TableCell>
                          <TableCell>
                            <StatusBadge kind="payment" value={order.paymentStatus} />
                          </TableCell>
                          <TableCell className="text-right text-[13px] font-semibold tabular-nums text-ink">
                            {formatMoney(order.totalAmount, order.currency)}
                          </TableCell>
                          <TableCell className="text-right text-[12px] tabular-nums">
                            <span className="block text-ink">
                              {formatMoney(order.paidAmount, order.currency)}
                            </span>
                            <span className="block text-muted-foreground">
                              {formatMoney(order.outstandingAmount, order.currency)}
                            </span>
                          </TableCell>
                          <TableCell>
                            {order.dueDate ? (
                              <span
                                className={
                                  overdue
                                    ? "inline-flex items-center gap-1 text-[12px] font-medium text-destructive"
                                    : "inline-flex items-center gap-1 text-[12px] text-muted-foreground"
                                }
                              >
                                <CalendarClock className="h-3.5 w-3.5" aria-hidden="true" />
                                {formatDate(order.dueDate)}
                              </span>
                            ) : (
                              <span className="text-[12px] text-muted-foreground">—</span>
                            )}
                          </TableCell>
                          <TableCell className="pr-5 text-right">
                            <Link
                              href={`/orders/${order.id}`}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-primary/10 hover:text-primary"
                              aria-label={`Открыть заказ ${order.number}`}
                            >
                              <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
                            </Link>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>

              <div className="divide-y divide-border/60 md:hidden">
                {result.items.map((order) => {
                  const clientName =
                    order.company?.name ??
                    order.contact?.name ??
                    order.clientSnapshot.company?.name ??
                    order.clientSnapshot.contact?.name ??
                    "Клиент не указан";
                  const overdue = isOverdue(order.dueDate, order.status);

                  return (
                    <Link
                      key={order.id}
                      href={`/orders/${order.id}`}
                      className="block px-4 py-4 transition-colors active:bg-muted/50"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="truncate text-[14px] font-semibold text-ink">
                            {order.number} · {order.title}
                          </p>
                          <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                            {clientName}
                          </p>
                        </div>
                        <ArrowUpRight
                          className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground"
                          aria-hidden="true"
                        />
                      </div>
                      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                        <StatusBadge kind="order" value={order.status} />
                        <StatusBadge kind="payment" value={order.paymentStatus} />
                        {order.dueDate ? (
                          <span
                            className={
                              overdue
                                ? "inline-flex items-center gap-1 rounded-full border border-destructive/30 bg-destructive/5 px-2 py-0.5 text-[10px] font-medium text-destructive"
                                : "inline-flex items-center gap-1 rounded-full border border-border/70 bg-white/70 px-2 py-0.5 text-[10px] font-medium text-muted-foreground"
                            }
                          >
                            <CalendarClock className="h-3 w-3" aria-hidden="true" />
                            до {formatDate(order.dueDate)}
                          </span>
                        ) : null}
                      </div>
                      <div className="mt-2 flex items-center justify-between text-[12px]">
                        <span className="text-muted-foreground">
                          Оплачено {formatMoney(order.paidAmount, order.currency)}
                        </span>
                        <span className="font-semibold tabular-nums text-ink">
                          {formatMoney(order.totalAmount, order.currency)}
                        </span>
                      </div>
                    </Link>
                  );
                })}
              </div>
            </>
          )}
        </CardContent>
        <DataPagination
          page={result.pagination.page}
          limit={result.pagination.limit}
          total={result.pagination.total}
          totalPages={result.pagination.totalPages}
          basePath="/orders"
          query={{
            search,
            status: status ?? "",
            paymentStatus: paymentStatus ?? "",
            sort,
            limit,
          }}
        />
      </Card>
    </div>
  );
}

const KPI_TONES = {
  primary: "text-primary",
  success: "text-success",
  warning: "text-warning",
  violet: "text-violet",
} as const;

function FinanceKpiRow({ summary }: { summary: FinanceSummary }) {
  const { totals, byCurrency } = summary;
  // The workspace may hold orders in several currencies; the KPI row uses the
  // dominant one so the totals are never summed across currencies.
  const dominantCurrency =
    byCurrency.length > 0
      ? byCurrency.reduce((best, item) =>
          item.orders > best.orders ? item : best,
        ).currency
      : ("RUB" as const);

  const cards = [
    {
      label: "Выручка по заказам",
      value: formatMoney(totals.totalAmount, dominantCurrency),
      hint: `${totals.orders} заказов`,
      icon: ShoppingBag,
      tone: "primary" as const,
    },
    {
      label: "Фактически оплачено",
      value: formatMoney(totals.netPaidAmount, dominantCurrency),
      hint: `Оплачено ${formatMoney(totals.paidAmount, dominantCurrency)}`,
      icon: Wallet,
      tone: "success" as const,
    },
    {
      label: "Ожидает оплаты",
      value: formatMoney(totals.outstandingAmount, dominantCurrency),
      hint: "Остаток по всем заказам",
      icon: CalendarClock,
      tone: "warning" as const,
    },
    {
      label: "Возвраты",
      value: formatMoney(totals.refundedAmount, dominantCurrency),
      hint: "Сумма оформленных возвратов",
      icon: Undo2,
      tone: "violet" as const,
    },
  ];

  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {cards.map((card) => {
        const Icon = card.icon;

        return (
          <Card key={card.label}>
            <CardContent className="flex items-start justify-between gap-3 p-4">
              <div className="min-w-0">
                <p className="text-[10px] font-medium uppercase tracking-[0.08em] text-muted-foreground">
                  {card.label}
                </p>
                <p
                  className={`mt-1.5 truncate text-[17px] font-semibold tabular-nums ${KPI_TONES[card.tone]}`}
                >
                  {card.value}
                </p>
                <p className="mt-1 truncate text-[11px] text-muted-foreground">
                  {card.hint}
                </p>
              </div>
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-muted/60 text-muted-foreground">
                <Icon className="h-4 w-4" aria-hidden="true" />
              </span>
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}
