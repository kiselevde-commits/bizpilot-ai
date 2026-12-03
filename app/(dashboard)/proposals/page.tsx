import Link from "next/link";
import {
  ArrowUpRight,
  Building2,
  FileText,
  Plus,
  RotateCcw,
  Search,
  ShoppingBag,
  SlidersHorizontal,
  User,
} from "lucide-react";
import {
  listProposals,
  type ProposalListQuery,
} from "@/services/proposal.service";
import { requireUser } from "@/lib/auth/session";
import { canManageOrders } from "@/lib/auth/roles";
import { paginationQuerySchema } from "@/lib/validation/query";
import { PROPOSAL_STATUSES } from "@/lib/constants";
import { formatDate, PROPOSAL_STATUS_LABELS } from "@/lib/utils/labels";
import { formatMoney } from "@/lib/utils/money";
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
import { Alert } from "@/components/ui/alert";

export const metadata = { title: "Предложения" };

export default async function ProposalsPage({
  searchParams,
}: Readonly<{
  searchParams: Promise<{
    page?: string;
    limit?: string;
    search?: string;
    status?: string;
    sort?: string;
  }>;
}>) {
  const user = await requireUser();
  const params = await searchParams;
  const canViewOrders = canManageOrders(user.role);

  const parsed = paginationQuerySchema.safeParse({
    page: Number(params.page ?? "1"),
    limit: Number(params.limit ?? "20"),
    search: params.search ?? "",
    sort: params.sort ?? "createdAt:desc",
  });

  const page = parsed.success ? parsed.data.page : 1;
  const limit = parsed.success ? parsed.data.limit : 20;
  const search = params.search ?? "";
  const status = params.status ?? undefined;
  const sort = parsed.success ? parsed.data.sort : "createdAt:desc";

  const query: ProposalListQuery = { page, limit, search, status, sort };

  let result;
  try {
    result = await listProposals(user, query);
  } catch {
    return (
      <div className="space-y-6">
        <PageHeader title="Предложения" description="Коммерческие предложения" />
        <Alert variant="destructive">
          Не удалось загрузить коммерческие предложения. Попробуйте позже.
        </Alert>
      </div>
    );
  }

  const hasFilters = Boolean(search || status);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Commercial proposals"
        title="Предложения"
        description="Коммерческие предложения, редакции и фиксация принятия клиентом."
        actions={
          <Button asChild>
            <Link href="/proposals/new">
              <Plus className="h-4 w-4" aria-hidden="true" />
              Новое предложение
            </Link>
          </Button>
        }
      />

      <form
        method="get"
        action="/proposals"
        aria-label="Фильтры предложений"
        className="glass-panel rounded-card p-4"
      >
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-[13px] font-semibold text-ink">
            <SlidersHorizontal className="h-4 w-4 text-primary" aria-hidden="true" />
            Поиск по предложениям
          </div>
          {hasFilters ? (
            <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-semibold text-primary">
              активен
            </span>
          ) : null}
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-10">
          <div className="flex min-w-0 flex-col gap-1.5 lg:col-span-5">
            <label
              htmlFor="proposal-search"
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
                id="proposal-search"
                name="search"
                type="search"
                defaultValue={search}
                placeholder="Номер или название предложения"
                className="pl-9"
              />
            </div>
          </div>

          <div className="flex min-w-0 flex-col gap-1.5 lg:col-span-3">
            <label
              htmlFor="proposal-status"
              className="text-[11px] font-medium text-muted-foreground"
            >
              Статус
            </label>
            <Select id="proposal-status" name="status" defaultValue={status ?? ""}>
              <option value="">Все статусы</option>
              {PROPOSAL_STATUSES.map((value) => (
                <option key={value} value={value}>
                  {PROPOSAL_STATUS_LABELS[value]}
                </option>
              ))}
            </Select>
          </div>

          <div className="flex items-end gap-2 sm:col-span-2 lg:col-span-10 lg:justify-end">
            <Button type="submit">
              <Search className="h-4 w-4" aria-hidden="true" />
              Применить
            </Button>
            <Button asChild variant="ghost">
              <Link href="/proposals">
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
              <FileText className="h-4 w-4" aria-hidden="true" />
            </span>
            <div>
              <CardTitle>Список предложений</CardTitle>
              <p className="mt-0.5 text-[11px] text-muted-foreground">
                {result.pagination.total} предложений в рабочем пространстве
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
                <FileText className="h-5 w-5" aria-hidden="true" />
              </span>
              <div>
                <h2 className="text-[15px] font-semibold">
                  {hasFilters ? "По фильтрам ничего не найдено" : "Предложений пока нет"}
                </h2>
                <p className="mt-1 max-w-sm text-[13px] text-muted-foreground">
                  {hasFilters
                    ? "Измените условия поиска или сбросьте фильтры."
                    : "Создайте первое коммерческое предложение для клиента и выпустите редакцию."}
                </p>
              </div>
              <Link
                href={hasFilters ? "/proposals" : "/proposals/new"}
                className="mt-1 text-[13px] font-medium text-primary hover:underline"
              >
                {hasFilters ? "Сбросить фильтры" : "Создать предложение"}
              </Link>
            </div>
          ) : (
            <>
              <div className="hidden md:block">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="min-w-[16rem] pl-5">Предложение</TableHead>
                      <TableHead>Клиент</TableHead>
                      <TableHead className="text-center">Редакция</TableHead>
                      <TableHead className="text-center">Статус</TableHead>
                      <TableHead className="text-right">Сумма</TableHead>
                      {canViewOrders ? (
                        <TableHead className="text-center">Заказ</TableHead>
                      ) : null}
                      <TableHead className="pr-5 text-right">Действия</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {result.items.map((proposal) => {
                      const revision = proposal.currentRevision;
                      const clientName =
                        proposal.company?.name ?? proposal.contact?.name ?? "Клиент не указан";

                      return (
                        <TableRow key={proposal.id} className="group">
                          <TableCell className="pl-5">
                            <div className="min-w-0">
                              <Link
                                href={`/proposals/${proposal.id}`}
                                className="block max-w-[24rem] truncate font-semibold text-ink transition-colors group-hover:text-primary"
                              >
                                {proposal.number} · {proposal.title}
                              </Link>
                              <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
                                Создано {formatDate(proposal.createdAt)}
                                {revision?.validUntil
                                  ? ` · до ${formatDate(revision.validUntil)}`
                                  : ""}
                              </span>
                            </div>
                          </TableCell>
                          <TableCell>
                            <div className="min-w-0">
                              <p className="max-w-[14rem] truncate text-[13px] font-medium text-ink">
                                {clientName}
                              </p>
                              <p className="mt-0.5 max-w-[14rem] truncate text-[11px] text-muted-foreground">
                                {proposal.company && proposal.contact
                                  ? proposal.contact.name
                                  : proposal.company?.inn
                                    ? `ИНН ${proposal.company.inn}`
                                    : proposal.contact?.email || proposal.contact?.phone || "—"}
                              </p>
                            </div>
                          </TableCell>
                          <TableCell className="text-center text-[12px] text-muted-foreground">
                            {revision ? `Ред. #${revision.revisionNumber}` : "—"}
                          </TableCell>
                          <TableCell className="text-center">
                            <StatusBadge
                              kind="proposal"
                              value={revision?.status ?? proposal.status}
                            />
                          </TableCell>
                          <TableCell className="text-right text-[13px] font-semibold tabular-nums text-ink">
                            {revision
                              ? formatMoney(revision.totalAmount, revision.currency)
                              : "—"}
                          </TableCell>
                          {canViewOrders ? (
                            <TableCell className="text-center">
                              {revision?.order ? (
                                <span className="inline-flex items-center gap-1 text-[12px] font-medium text-muted-foreground">
                                  <ShoppingBag className="h-3 w-3" aria-hidden="true" />
                                  {revision.order.number}
                                </span>
                              ) : (
                                <span className="text-[12px] text-muted-foreground">—</span>
                              )}
                            </TableCell>
                          ) : null}
                          <TableCell className="pr-5 text-right">
                            <Link
                              href={`/proposals/${proposal.id}`}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-primary/10 hover:text-primary"
                              aria-label="Открыть предложение"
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
                {result.items.map((proposal) => {
                  const revision = proposal.currentRevision;
                  const clientName =
                    proposal.company?.name ?? proposal.contact?.name ?? "Клиент не указан";

                  return (
                    <Link
                      key={proposal.id}
                      href={`/proposals/${proposal.id}`}
                      className="block px-4 py-4 transition-colors active:bg-muted/50"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="truncate text-[14px] font-semibold text-ink">
                            {proposal.number} · {proposal.title}
                          </p>
                          <p className="mt-0.5 flex items-center gap-1 truncate text-[11px] text-muted-foreground">
                            <Building2 className="h-3 w-3 shrink-0" aria-hidden="true" />
                            {clientName}
                          </p>
                        </div>
                        <ArrowUpRight
                          className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground"
                          aria-hidden="true"
                        />
                      </div>
                      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                        <StatusBadge kind="proposal" value={revision?.status ?? proposal.status} />
                        {revision ? (
                          <span className="inline-flex items-center gap-1 rounded-full border border-border/70 bg-white/70 px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                            <FileText className="h-3 w-3" aria-hidden="true" />
                            Ред. #{revision.revisionNumber}
                          </span>
                        ) : null}
                        {proposal.contact ? (
                          <span className="inline-flex items-center gap-1 rounded-full border border-border/70 bg-white/70 px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                            <User className="h-3 w-3" aria-hidden="true" />
                            {proposal.contact.name}
                          </span>
                        ) : null}
                      </div>
                      <div className="mt-2 flex items-center justify-between text-[12px]">
                        <span className="text-muted-foreground">
                          {revision?.validUntil ? `до ${formatDate(revision.validUntil)}` : "—"}
                        </span>
                        <span className="font-semibold tabular-nums text-ink">
                          {revision
                            ? formatMoney(revision.totalAmount, revision.currency)
                            : "—"}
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
          basePath="/proposals"
          query={{ search, status: status ?? "", sort, limit }}
        />
      </Card>
    </div>
  );
}
