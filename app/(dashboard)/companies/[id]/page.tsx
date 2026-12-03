import "server-only";
import { getCompany } from "@/services/company.service";
import { requireUser } from "@/lib/auth/session";
import { canManageOrders } from "@/lib/auth/roles";
import { notFound } from "next/navigation";
import Link from "next/link";
import {
  ArrowUpRight,
  Building2,
  Edit3,
  FileText,
  Globe,
  History,
  Landmark,
  Mail,
  MapPin,
  Phone,
  ShoppingBag,
  Users,
} from "lucide-react";
import { PageHeader } from "@/components/layout/page-header";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { initials } from "@/lib/utils/initials";
import { formatMoney } from "@/lib/utils/money";
import { formatDateTime } from "@/lib/utils/labels";

type CompanyDetail = NonNullable<Awaited<ReturnType<typeof getCompany>>>;

const ACTIVITY_ACTION_LABELS: Record<string, string> = {
  "company.created": "Организация создана",
  "company.updated": "Организация обновлена",
  "company.deleted": "Организация удалена",
};

export default async function CompanyDetailPage({
  params,
}: Readonly<{
  params: Promise<{ id: string }>;
}>) {
  const { id } = await params;
  const user = await requireUser();
  const canViewOrders = canManageOrders(user.role);

  const company = (await getCompany(user, id)) as CompanyDetail | null;

  if (!company) {
    notFound();
  }

  const orders = company.orders ?? [];

  const hasBankingDetails = Boolean(
    company.bankName ||
      company.bik ||
      company.checkingAccount ||
      company.correspondentAccount,
  );

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="CRM company"
        title={company.name}
        description={
          [company.legalName, company.inn ? `ИНН ${company.inn}` : null]
            .filter(Boolean)
            .join(" · ") || "Реквизиты не заполнены"
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" size="sm">
              <Link href={`/proposals/new?companyId=${company.id}`}>
                <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                Создать КП
              </Link>
            </Button>
            <Button asChild size="sm">
              <Link href={`/companies/${company.id}/edit`}>
                <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                Редактировать
              </Link>
            </Button>
          </div>
        }
      />

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="space-y-4">
          {company.notes ? (
            <Card>
              <CardHeader className="flex-row items-center gap-2.5 space-y-0 pb-4">
                <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                  <Building2 className="h-4 w-4" aria-hidden="true" />
                </span>
                <CardTitle>Примечания</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="rounded-xl border border-border/60 bg-muted/25 p-4">
                  <p className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-muted-foreground">
                    {company.notes}
                  </p>
                </div>
              </CardContent>
            </Card>
          ) : null}

          <Card>
            <CardHeader className="flex-row items-center justify-between space-y-0 pb-4">
              <div className="flex items-center gap-2.5">
                <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-aqua/10 text-aqua">
                  <Users className="h-4 w-4" aria-hidden="true" />
                </span>
                <div>
                  <CardTitle>Контактные лица</CardTitle>
                  <p className="mt-0.5 text-[11px] text-muted-foreground">
                    {company.contacts.length} контактов организации
                  </p>
                </div>
              </div>
              <Link
                href={`/crm/new?companyId=${company.id}`}
                className="hidden text-[12px] font-medium text-primary hover:underline sm:block"
              >
                Добавить контакт
              </Link>
            </CardHeader>
            <CardContent>
              {company.contacts.length === 0 ? (
                <EmptyRow icon={Users} text="У организации пока нет контактных лиц." />
              ) : (
                <ul className="space-y-2">
                  {company.contacts.map((contact) => (
                    <li
                      key={contact.id}
                      className="group flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/70 bg-white/60 p-3 transition-all duration-150 hover:border-primary/20 hover:bg-white hover:shadow-soft"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <Avatar className="h-9 w-9 rounded-xl">
                          <AvatarFallback className="rounded-xl text-[11px]">
                            {initials(contact.name)}
                          </AvatarFallback>
                        </Avatar>
                        <div className="min-w-0">
                          <Link
                            href={`/crm/${contact.id}`}
                            className="block truncate text-[13px] font-semibold text-ink transition-colors group-hover:text-primary"
                          >
                            {contact.name}
                          </Link>
                          <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                            {[contact.position, contact.email || contact.phone]
                              .filter(Boolean)
                              .join(" · ") || "Контакты не указаны"}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <StatusBadge kind="contact" value={contact.status} />
                        <Link
                          href={`/crm/${contact.id}`}
                          className="inline-flex items-center gap-1 text-[12px] font-medium text-primary hover:underline"
                        >
                          Открыть
                          <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                        </Link>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex-row items-center justify-between space-y-0 pb-4">
              <div className="flex items-center gap-2.5">
                <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
                  <FileText className="h-4 w-4" aria-hidden="true" />
                </span>
                <div>
                  <CardTitle>Коммерческие предложения</CardTitle>
                  <p className="mt-0.5 text-[11px] text-muted-foreground">
                    {company.proposals.length} КП по организации
                  </p>
                </div>
              </div>
              <Link
                href={`/proposals/new?companyId=${company.id}`}
                className="hidden text-[12px] font-medium text-primary hover:underline sm:block"
              >
                Создать КП
              </Link>
            </CardHeader>
            <CardContent>
              {company.proposals.length === 0 ? (
                <EmptyRow icon={FileText} text="У организации пока нет коммерческих предложений." />
              ) : (
                <ul className="space-y-2">
                  {company.proposals.map((proposal) => (
                    <li
                      key={proposal.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/70 bg-white/60 p-3"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-[13px] font-semibold text-ink">
                          {proposal.number} · {proposal.title}
                        </p>
                        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                          <StatusBadge kind="proposal" value={proposal.status} />
                          <span className="text-[11px] text-muted-foreground">
                            {proposal.currentRevision
                              ? `Ревизия ${proposal.currentRevision.revisionNumber}`
                              : "Без ревизии"}
                          </span>
                        </div>
                      </div>
                      <span className="text-[13px] font-semibold tabular-nums text-ink">
                        {proposal.currentRevision
                          ? formatMoney(
                              proposal.currentRevision.totalAmount,
                              proposal.currency,
                            )
                          : "—"}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          {canViewOrders ? (
            <Card>
              <CardHeader className="flex-row items-center justify-between space-y-0 pb-4">
                <div className="flex items-center gap-2.5">
                  <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-iris/10 text-iris">
                    <ShoppingBag className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <div>
                    <CardTitle>Заказы</CardTitle>
                    <p className="mt-0.5 text-[11px] text-muted-foreground">
                      {orders.length} заказов организации
                    </p>
                  </div>
                </div>
              </CardHeader>
              <CardContent>
                {orders.length === 0 ? (
                  <EmptyRow icon={ShoppingBag} text="У организации пока нет заказов." />
                ) : (
                  <ul className="space-y-2">
                    {orders.map((order) => (
                      <li
                        key={order.id}
                        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/70 bg-white/60 p-3"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-[13px] font-semibold text-ink">
                            {order.number} · {order.title}
                          </p>
                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                            <StatusBadge kind="order" value={order.status} />
                            <StatusBadge kind="payment" value={order.paymentStatus} />
                          </div>
                        </div>
                        <div className="text-right">
                          <p className="text-[13px] font-semibold tabular-nums text-ink">
                            {formatMoney(order.totalAmount, order.currency)}
                          </p>
                          <p className="mt-0.5 text-[11px] tabular-nums text-muted-foreground">
                            Остаток: {formatMoney(order.outstandingAmount, order.currency)}
                          </p>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
          ) : null}

          <Card>
            <CardHeader className="flex-row items-center gap-2.5 space-y-0 pb-4">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                <History className="h-4 w-4" aria-hidden="true" />
              </span>
              <div>
                <CardTitle>История взаимодействий</CardTitle>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  Последние изменения карточки организации
                </p>
              </div>
            </CardHeader>
            <CardContent>
              {company.activityLogs.length === 0 ? (
                <EmptyRow icon={History} text="История взаимодействий пока пуста." />
              ) : (
                <ul className="space-y-2">
                  {company.activityLogs.map((log) => (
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
        </div>

        <aside className="space-y-4">
          <Card className="relative overflow-hidden">
            <div
              className="pointer-events-none absolute inset-x-0 top-0 h-28 bg-gradient-to-b from-aqua/[0.09] to-transparent"
              aria-hidden="true"
            />
            <CardContent className="relative p-5">
              <div className="flex items-start justify-between gap-3">
                <Avatar className="h-14 w-14 rounded-2xl shadow-soft">
                  <AvatarFallback className="rounded-2xl text-[16px]">
                    <Building2 className="h-6 w-6" aria-hidden="true" />
                  </AvatarFallback>
                </Avatar>
                <StatusBadge kind="company" value={company.status} />
              </div>

              <div className="mt-5 space-y-3 border-t border-border/70 pt-4">
                <InfoRow label="Юридическое название">
                  <span className="text-muted-foreground">{company.legalName || "—"}</span>
                </InfoRow>
                <InfoRow label="ИНН">
                  <span className="tabular-nums text-muted-foreground">{company.inn || "—"}</span>
                </InfoRow>
                <InfoRow label="КПП">
                  <span className="tabular-nums text-muted-foreground">{company.kpp || "—"}</span>
                </InfoRow>
                <InfoRow label="ОГРН / ОГРНИП">
                  <span className="tabular-nums text-muted-foreground">{company.ogrn || "—"}</span>
                </InfoRow>
                <InfoRow label="Создана">
                  <span className="text-muted-foreground">{formatDateTime(company.createdAt)}</span>
                </InfoRow>
                <InfoRow label="Обновлена">
                  <span className="text-muted-foreground">{formatDateTime(company.updatedAt)}</span>
                </InfoRow>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-4">
              <CardTitle>Контакты</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <IconRow icon={Mail} label="Email">
                {company.email ? (
                  <a
                    href={`mailto:${company.email}`}
                    className="break-all font-medium text-primary hover:underline"
                  >
                    {company.email}
                  </a>
                ) : (
                  <span className="text-muted-foreground">—</span>
                )}
              </IconRow>
              <IconRow icon={Phone} label="Телефон">
                {company.phone ? (
                  <a
                    href={`tel:${company.phone}`}
                    className="font-medium text-primary hover:underline"
                  >
                    {company.phone}
                  </a>
                ) : (
                  <span className="text-muted-foreground">—</span>
                )}
              </IconRow>
              <IconRow icon={Globe} label="Сайт">
                {company.website ? (
                  /^https?:\/\//i.test(company.website) ? (
                    <a
                      href={company.website}
                      target="_blank"
                      rel="noreferrer noopener"
                      className="break-all font-medium text-primary hover:underline"
                    >
                      {company.website}
                    </a>
                  ) : (
                    <span className="break-all text-muted-foreground">{company.website}</span>
                  )
                ) : (
                  <span className="text-muted-foreground">—</span>
                )}
              </IconRow>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-4">
              <CardTitle>Адреса</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <IconRow icon={MapPin} label="Юридический адрес">
                <span className="text-muted-foreground">{company.legalAddress || "—"}</span>
              </IconRow>
              <IconRow icon={MapPin} label="Фактический адрес">
                <span className="text-muted-foreground">{company.actualAddress || "—"}</span>
              </IconRow>
            </CardContent>
          </Card>

          {hasBankingDetails ? (
            <Card>
              <CardHeader className="flex-row items-center gap-2.5 space-y-0 pb-4">
                <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-iris/10 text-iris">
                  <Landmark className="h-4 w-4" aria-hidden="true" />
                </span>
                <CardTitle>Банковские реквизиты</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <InfoRow label="Банк">
                  <span className="text-muted-foreground">{company.bankName || "—"}</span>
                </InfoRow>
                <InfoRow label="БИК">
                  <span className="tabular-nums text-muted-foreground">{company.bik || "—"}</span>
                </InfoRow>
                <InfoRow label="Расчётный счёт">
                  <span className="tabular-nums text-muted-foreground">
                    {company.checkingAccount || "—"}
                  </span>
                </InfoRow>
                <InfoRow label="Корреспондентский счёт">
                  <span className="tabular-nums text-muted-foreground">
                    {company.correspondentAccount || "—"}
                  </span>
                </InfoRow>
              </CardContent>
            </Card>
          ) : null}

          <Card className="border-primary/[0.12] bg-primary/[0.03]">
            <CardContent className="p-4">
              <div className="flex items-start gap-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white text-primary shadow-soft">
                  <Building2 className="h-4 w-4" aria-hidden="true" />
                </span>
                <div>
                  <p className="text-[12px] font-semibold text-ink">Единая карточка клиента</p>
                  <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                    Контактные лица, предложения и заказы собраны в одном месте, чтобы история
                    сделки не терялась.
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
