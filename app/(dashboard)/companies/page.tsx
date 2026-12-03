import Link from "next/link";
import {
  ArrowUpRight,
  Building2,
  FileText,
  Mail,
  Phone,
  Plus,
  RotateCcw,
  Search,
  ShoppingBag,
  SlidersHorizontal,
  Users,
} from "lucide-react";
import { listCompanies, type CompanyListQuery } from "@/services/company.service";
import { requireUser } from "@/lib/auth/session";
import { canManageOrders } from "@/lib/auth/roles";
import { paginationQuerySchema } from "@/lib/validation/query";
import { COMPANY_STATUSES } from "@/lib/constants";
import { COMPANY_STATUS_LABELS } from "@/lib/utils/labels";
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

export const metadata = { title: "Организации" };

export default async function CompaniesPage({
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

  const query: CompanyListQuery = { page, limit, search, status, sort };

  let result;
  try {
    result = await listCompanies(user, query);
  } catch {
    return (
      <div className="space-y-6">
        <PageHeader title="Организации" description="Управление организациями" />
        <Alert variant="destructive">
          Не удалось загрузить организации. Попробуйте позже.
        </Alert>
      </div>
    );
  }

  const hasFilters = Boolean(search || status);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Company base"
        title="Организации"
        description="B2B-клиенты, реквизиты и связи с контактными лицами, предложениями и заказами."
        actions={
          <Button asChild>
            <Link href="/companies/new">
              <Plus className="h-4 w-4" aria-hidden="true" />
              Новая организация
            </Link>
          </Button>
        }
      />

      <form
        method="get"
        action="/companies"
        aria-label="Фильтры организаций"
        className="glass-panel rounded-card p-4"
      >
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-[13px] font-semibold text-ink">
            <SlidersHorizontal className="h-4 w-4 text-primary" aria-hidden="true" />
            Поиск по организациям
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
              htmlFor="company-search"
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
                id="company-search"
                name="search"
                type="search"
                defaultValue={search}
                placeholder="Название, ИНН, email или телефон"
                className="pl-9"
              />
            </div>
          </div>

          <div className="flex min-w-0 flex-col gap-1.5 lg:col-span-3">
            <label
              htmlFor="company-status"
              className="text-[11px] font-medium text-muted-foreground"
            >
              Статус
            </label>
            <Select id="company-status" name="status" defaultValue={status ?? ""}>
              <option value="">Все статусы</option>
              {COMPANY_STATUSES.map((value) => (
                <option key={value} value={value}>
                  {COMPANY_STATUS_LABELS[value]}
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
              <Link href="/companies">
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
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-aqua/10 text-aqua">
              <Building2 className="h-4 w-4" aria-hidden="true" />
            </span>
            <div>
              <CardTitle>Список организаций</CardTitle>
              <p className="mt-0.5 text-[11px] text-muted-foreground">
                {result.pagination.total} организаций в рабочем пространстве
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
              <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-aqua/10 text-aqua">
                <Building2 className="h-5 w-5" aria-hidden="true" />
              </span>
              <div>
                <h2 className="text-[15px] font-semibold">
                  {hasFilters ? "По фильтрам ничего не найдено" : "Организаций пока нет"}
                </h2>
                <p className="mt-1 max-w-sm text-[13px] text-muted-foreground">
                  {hasFilters
                    ? "Измените условия поиска или сбросьте фильтры."
                    : "Создайте первую организацию, чтобы добавлять контактных лиц и вести сделки."}
                </p>
              </div>
              <Link
                href={hasFilters ? "/companies" : "/companies/new"}
                className="mt-1 text-[13px] font-medium text-primary hover:underline"
              >
                {hasFilters ? "Сбросить фильтры" : "Создать организацию"}
              </Link>
            </div>
          ) : (
            <>
              <div className="hidden md:block">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="min-w-[15rem] pl-5">Организация</TableHead>
                      <TableHead className="hidden xl:table-cell">Email</TableHead>
                      <TableHead className="hidden 2xl:table-cell">Телефон</TableHead>
                      <TableHead className="text-center">Статус</TableHead>
                      <TableHead className="hidden text-center sm:table-cell">Контакты</TableHead>
                      <TableHead className="hidden text-center sm:table-cell">КП</TableHead>
                      {canViewOrders ? (
                        <TableHead className="hidden text-center sm:table-cell">Заказы</TableHead>
                      ) : null}
                      <TableHead className="pr-5 text-right">Действия</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {result.items.map((company) => (
                      <TableRow key={company.id} className="group">
                        <TableCell className="pl-5">
                          <div className="min-w-0">
                            <Link
                              href={`/companies/${company.id}`}
                              className="block max-w-[20rem] truncate font-semibold text-ink transition-colors group-hover:text-primary"
                            >
                              {company.name}
                            </Link>
                            <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
                              {[company.legalName, company.inn ? `ИНН ${company.inn}` : null]
                                .filter(Boolean)
                                .join(" · ") || "Реквизиты не заполнены"}
                            </span>
                          </div>
                        </TableCell>
                        <TableCell className="hidden max-w-[15rem] truncate text-[13px] text-muted-foreground xl:table-cell">
                          {company.email || "—"}
                        </TableCell>
                        <TableCell className="hidden whitespace-nowrap text-[13px] text-muted-foreground 2xl:table-cell">
                          {company.phone || "—"}
                        </TableCell>
                        <TableCell className="text-center">
                          <StatusBadge kind="company" value={company.status} />
                        </TableCell>
                        <TableCell className="hidden text-center text-[13px] font-medium tabular-nums sm:table-cell">
                          {company._count.contacts}
                        </TableCell>
                        <TableCell className="hidden text-center text-[13px] font-medium tabular-nums sm:table-cell">
                          {company._count.proposals}
                        </TableCell>
                        {canViewOrders ? (
                          <TableCell className="hidden text-center text-[13px] font-medium tabular-nums sm:table-cell">
                            {company._count.orders ?? 0}
                          </TableCell>
                        ) : null}
                        <TableCell className="pr-5 text-right">
                          <Link
                            href={`/companies/${company.id}`}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-primary/10 hover:text-primary"
                            aria-label="Открыть карточку организации"
                          >
                            <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
                          </Link>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>

              <div className="divide-y divide-border/60 md:hidden">
                {result.items.map((company) => (
                  <Link
                    key={company.id}
                    href={`/companies/${company.id}`}
                    className="block px-4 py-4 transition-colors active:bg-muted/50"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-[14px] font-semibold text-ink">{company.name}</p>
                        <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                          {company.inn ? `ИНН ${company.inn}` : company.legalName || "Без реквизитов"}
                        </p>
                      </div>
                      <ArrowUpRight
                        className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground"
                        aria-hidden="true"
                      />
                    </div>
                    <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                      {company.email ? (
                        <span className="inline-flex min-w-0 items-center gap-1">
                          <Mail className="h-3 w-3 shrink-0" aria-hidden="true" />
                          <span className="truncate">{company.email}</span>
                        </span>
                      ) : null}
                      {company.phone ? (
                        <span className="inline-flex items-center gap-1">
                          <Phone className="h-3 w-3 shrink-0" aria-hidden="true" />
                          {company.phone}
                        </span>
                      ) : null}
                    </div>
                    <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                      <StatusBadge kind="company" value={company.status} />
                      <span className="inline-flex items-center gap-1 rounded-full border border-border/70 bg-white/70 px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                        <Users className="h-3 w-3" aria-hidden="true" />
                        {company._count.contacts}
                      </span>
                      <span className="inline-flex items-center gap-1 rounded-full border border-border/70 bg-white/70 px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                        <FileText className="h-3 w-3" aria-hidden="true" />
                        {company._count.proposals}
                      </span>
                      {canViewOrders ? (
                        <span className="inline-flex items-center gap-1 rounded-full border border-border/70 bg-white/70 px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                          <ShoppingBag className="h-3 w-3" aria-hidden="true" />
                          {company._count.orders ?? 0}
                        </span>
                      ) : null}
                    </div>
                  </Link>
                ))}
              </div>
            </>
          )}
        </CardContent>
        <DataPagination
          page={result.pagination.page}
          limit={result.pagination.limit}
          total={result.pagination.total}
          totalPages={result.pagination.totalPages}
          basePath="/companies"
          query={{ search, status: status ?? "", sort, limit }}
        />
      </Card>
    </div>
  );
}
