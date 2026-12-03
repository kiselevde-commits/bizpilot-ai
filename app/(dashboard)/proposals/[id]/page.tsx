import "server-only";
import { getProposal } from "@/services/proposal.service";
import { requireUser } from "@/lib/auth/session";
import { canAcceptProposal, canManageOrders } from "@/lib/auth/roles";
import {
  parseProposalClientSnapshot,
  type ProposalClientSnapshot,
} from "@/lib/utils/proposal-snapshot";
import {
  ACCEPTANCE_METHOD_LABELS,
  formatDate,
  formatDateTime,
  formatQuantity,
  PROPOSAL_STATUS_LABELS,
} from "@/lib/utils/labels";
import { formatMoney } from "@/lib/utils/money";
import { notFound } from "next/navigation";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowLeft,
  Building2,
  CheckCircle2,
  Clock,
  FileText,
  History,
  Info,
  Landmark,
  Mail,
  MapPin,
  Phone,
  ShoppingBag,
  User,
} from "lucide-react";
import { PageHeader } from "@/components/layout/page-header";
import { ProposalDetailActions } from "@/components/proposals/proposal-detail-actions";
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
  "proposal.created": "Предложение создано",
  "proposal.draft_updated": "Черновик обновлён",
  "proposal.issued": "Редакция выпущена",
  "proposal.revision_created": "Создана новая редакция",
  "proposal.accepted": "Принятие зафиксировано",
  "proposal.declined": "Предложение отклонено",
  "proposal.expired": "Срок действия истёк",
};

export const metadata = { title: "Коммерческое предложение" };

export default async function ProposalDetailPage({
  params,
  searchParams,
}: Readonly<{
  params: Promise<{ id: string }>;
  searchParams: Promise<{ revision?: string }>;
}>) {
  const { id } = await params;
  const query = await searchParams;
  const user = await requireUser();
  const canViewOrders = canManageOrders(user.role);

  const proposal = await getProposal(user, id);

  if (!proposal) {
    notFound();
  }

  const currentRevision = proposal.currentRevision;
  const requestedNumber =
    query.revision && /^\d+$/.test(query.revision) ? Number(query.revision) : null;
  const requestedMatch = requestedNumber
    ? proposal.revisions.find(
        (revision) => revision.revisionNumber === requestedNumber,
      ) ?? null
    : null;
  const selectedRevision = requestedMatch ?? currentRevision;
  const revisionMissing = requestedNumber !== null && !requestedMatch;

  if (!selectedRevision) {
    return (
      <div className="space-y-5">
        <PageHeader
          eyebrow="Commercial proposal"
          title={`${proposal.number} · ${proposal.title}`}
          description="Предложение ещё не содержит редакций."
        />
        <Alert variant="warning">
          <Info className="h-4 w-4" aria-hidden="true" />
          <AlertTitle>Редакции отсутствуют</AlertTitle>
          <AlertDescription>
            Создайте черновик и выпустите первую редакцию предложения.
          </AlertDescription>
        </Alert>
        <Link
          href="/proposals"
          className="inline-flex items-center gap-1.5 text-[12px] font-medium text-muted-foreground transition-colors hover:text-primary"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          К списку предложений
        </Link>
      </div>
    );
  }

  const snapshot = parseProposalClientSnapshot(selectedRevision.clientSnapshot);
  const acceptance = selectedRevision.acceptance;
  const isCurrentView = selectedRevision.id === currentRevision?.id;
  const order = canViewOrders ? currentRevision?.order ?? null : null;
  const orders = proposal.orders ?? [];
  const taxLabel =
    selectedRevision.taxMode === "INCLUDED"
      ? "НДС включён в сумму"
      : selectedRevision.taxMode === "EXCLUDED"
        ? "НДС сверх суммы"
        : "Налог";

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Commercial proposal"
        title={`${proposal.number} · ${proposal.title}`}
        description={
          snapshot.company?.name ??
          snapshot.contact?.name ??
          "Клиент не указан в снимке редакции"
        }
        actions={
          <ProposalDetailActions
            proposalId={proposal.id}
            proposalNumber={proposal.number}
            proposalStatus={proposal.status}
            currentRevision={
              currentRevision
                ? {
                    id: currentRevision.id,
                    revisionNumber: currentRevision.revisionNumber,
                    status: currentRevision.status,
                    validUntil: currentRevision.validUntil,
                  }
                : null
            }
            selectedRevisionId={selectedRevision.id}
            order={order ? { id: order.id, number: order.number } : null}
            canAccept={canAcceptProposal(user.role)}
            canManageOrders={canViewOrders}
            isCurrentView={isCurrentView}
          />
        }
      />

      {revisionMissing ? (
        <Alert variant="warning">
          <AlertTriangle className="h-4 w-4" aria-hidden="true" />
          <AlertTitle>Редакция не найдена</AlertTitle>
          <AlertDescription>
            Запрошенная редакция не существует. Показана текущая редакция.
          </AlertDescription>
        </Alert>
      ) : null}

      {!isCurrentView && currentRevision ? (
        <Alert variant="warning">
          <History className="h-4 w-4" aria-hidden="true" />
          <AlertTitle>Просмотр исторической редакции #{selectedRevision.revisionNumber}</AlertTitle>
          <AlertDescription>
            Снимок клиента и состав позиций зафиксированы на момент выпуска. Текущая
            редакция — #{currentRevision.revisionNumber}.{" "}
            <Link href={`/proposals/${proposal.id}`} className="font-medium text-primary hover:underline">
              Перейти к текущей
            </Link>
          </AlertDescription>
        </Alert>
      ) : null}

      {proposal.status === "DECLINED" && proposal.declineReason ? (
        <Alert variant="destructive">
          <AlertTriangle className="h-4 w-4" aria-hidden="true" />
          <AlertTitle>Предложение отклонено</AlertTitle>
          <AlertDescription>{proposal.declineReason}</AlertDescription>
        </Alert>
      ) : null}

      {acceptance ? (
        <Card className="border-success/25 bg-success/[0.04]">
          <CardHeader className="flex-row items-center gap-2.5 space-y-0 pb-4">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-success/15 text-success">
              <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
            </span>
            <div>
              <CardTitle>Принятие зафиксировано</CardTitle>
              <p className="mt-0.5 text-[11px] text-muted-foreground">
                Редакция #{selectedRevision.revisionNumber} ·{" "}
                {ACCEPTANCE_METHOD_LABELS[acceptance.method]}
              </p>
            </div>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <InfoRow label="Дата и время принятия">
              <span className="text-muted-foreground">
                {formatDateTime(acceptance.acceptedAt)}
              </span>
            </InfoRow>
            <InfoRow label="Ответственный сотрудник">
              <span className="text-muted-foreground">
                {acceptance.acceptedBy.name}
                {acceptance.acceptedBy.email ? ` · ${acceptance.acceptedBy.email}` : ""}
              </span>
            </InfoRow>
            <InfoRow label="Способ подтверждения">
              <span className="text-muted-foreground">
                {ACCEPTANCE_METHOD_LABELS[acceptance.method]}
              </span>
            </InfoRow>
            <InfoRow label="Ссылка на подтверждение">
              {acceptance.confirmationUrl ? (
                /^https?:\/\//i.test(acceptance.confirmationUrl) ? (
                  <a
                    href={acceptance.confirmationUrl}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="break-all font-medium text-primary hover:underline"
                  >
                    {acceptance.confirmationUrl}
                  </a>
                ) : (
                  <span className="break-words text-muted-foreground">
                    {acceptance.confirmationUrl}
                  </span>
                )
              ) : (
                <span className="text-muted-foreground">—</span>
              )}
            </InfoRow>
            {acceptance.comment ? (
              <div className="sm:col-span-2">
                <InfoRow label="Комментарий">
                  <span className="whitespace-pre-wrap text-muted-foreground">
                    {acceptance.comment}
                  </span>
                </InfoRow>
              </div>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="space-y-4">
          <Card>
            <CardHeader className="flex-row items-center justify-between space-y-0 pb-4">
              <div className="flex items-center gap-2.5">
                <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
                  <FileText className="h-4 w-4" aria-hidden="true" />
                </span>
                <div>
                  <CardTitle>
                    Редакция #{selectedRevision.revisionNumber}
                  </CardTitle>
                  <p className="mt-0.5 text-[11px] text-muted-foreground">
                    {selectedRevision.issuedAt
                      ? `Выпущена ${formatDateTime(selectedRevision.issuedAt)}`
                      : `Черновик от ${formatDate(selectedRevision.issueDate)}`}
                  </p>
                </div>
              </div>
              <StatusBadge kind="proposal" value={selectedRevision.status} />
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-3">
                <InfoRow label="Дата выпуска">
                  <span className="text-muted-foreground">
                    {formatDate(selectedRevision.issueDate)}
                  </span>
                </InfoRow>
                <InfoRow label="Действительно до">
                  <span className="text-muted-foreground">
                    {selectedRevision.validUntil
                      ? formatDate(selectedRevision.validUntil)
                      : "—"}
                  </span>
                </InfoRow>
                <InfoRow label="Валюта">
                  <span className="text-muted-foreground">
                    {selectedRevision.currency}
                  </span>
                </InfoRow>
              </div>

              {selectedRevision.description ? (
                <div className="rounded-xl border border-border/60 bg-muted/25 p-3.5">
                  <p className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-muted-foreground">
                    {selectedRevision.description}
                  </p>
                </div>
              ) : null}

              <div className="overflow-hidden rounded-xl border border-border/70">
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
                    {selectedRevision.items.map((item) => (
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
                          {formatMoney(item.unitPrice, selectedRevision.currency)}
                        </TableCell>
                        <TableCell className="text-right text-[12px] tabular-nums text-muted-foreground">
                          {item.discountPercent.isZero()
                            ? "—"
                            : `${formatQuantity(item.discountPercent)}%`}
                        </TableCell>
                        <TableCell className="text-right text-[13px] font-semibold tabular-nums text-ink">
                          {formatMoney(item.lineTotal, selectedRevision.currency)}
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
                    value={formatMoney(
                      selectedRevision.subtotalAmount,
                      selectedRevision.currency,
                    )}
                  />
                  <TotalRow
                    label="Скидка"
                    value={formatMoney(
                      selectedRevision.discountAmount,
                      selectedRevision.currency,
                    )}
                  />
                  <TotalRow
                    label={taxLabel}
                    value={formatMoney(
                      selectedRevision.taxAmount,
                      selectedRevision.currency,
                    )}
                  />
                  <div className="flex items-center justify-between border-t border-border/70 pt-2.5">
                    <span className="text-[13px] font-semibold text-ink">Итого</span>
                    <span className="text-[16px] font-semibold tabular-nums text-primary">
                      {formatMoney(
                        selectedRevision.totalAmount,
                        selectedRevision.currency,
                      )}
                    </span>
                  </div>
                </div>
              </div>

              {selectedRevision.paymentTerms || selectedRevision.notes ? (
                <div className="grid gap-4 sm:grid-cols-2">
                  {selectedRevision.paymentTerms ? (
                    <InfoRow label="Условия оплаты">
                      <span className="whitespace-pre-wrap text-muted-foreground">
                        {selectedRevision.paymentTerms}
                      </span>
                    </InfoRow>
                  ) : null}
                  {selectedRevision.notes ? (
                    <InfoRow label="Примечания">
                      <span className="whitespace-pre-wrap text-muted-foreground">
                        {selectedRevision.notes}
                      </span>
                    </InfoRow>
                  ) : null}
                </div>
              ) : null}
            </CardContent>
          </Card>

          <SnapshotCard snapshot={snapshot} />

          {canViewOrders ? (
            <Card>
              <CardHeader className="flex-row items-center justify-between space-y-0 pb-4">
                <div className="flex items-center gap-2.5">
                  <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-iris/10 text-iris">
                    <ShoppingBag className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <div>
                    <CardTitle>Связанные заказы</CardTitle>
                    <p className="mt-0.5 text-[11px] text-muted-foreground">
                      {orders.length} заказов по предложению
                    </p>
                  </div>
                </div>
              </CardHeader>
              <CardContent>
                {orders.length === 0 ? (
                  <EmptyRow icon={ShoppingBag} text="Заказы по предложению ещё не созданы." />
                ) : (
                  <ul className="space-y-2">
                    {orders.map((proposalOrder) => (
                      <li
                        key={proposalOrder.id}
                        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/70 bg-white/60 p-3"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-[13px] font-semibold text-ink">
                            {proposalOrder.number} · {proposalOrder.title}
                          </p>
                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                            <StatusBadge kind="order" value={proposalOrder.status} />
                            <StatusBadge kind="payment" value={proposalOrder.paymentStatus} />
                            <span className="text-[11px] text-muted-foreground">
                              {formatDateTime(proposalOrder.createdAt)}
                            </span>
                          </div>
                        </div>
                        <div className="text-right">
                          <p className="text-[13px] font-semibold tabular-nums text-ink">
                            {formatMoney(proposalOrder.totalAmount, proposalOrder.currency)}
                          </p>
                          <p className="mt-0.5 text-[11px] tabular-nums text-muted-foreground">
                            Остаток:{" "}
                            {formatMoney(
                              proposalOrder.outstandingAmount,
                              proposalOrder.currency,
                            )}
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
                <CardTitle>История изменений</CardTitle>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  Коммерческие действия по предложению
                </p>
              </div>
            </CardHeader>
            <CardContent>
              {proposal.activityLogs.length === 0 ? (
                <EmptyRow icon={History} text="История изменений пока пуста." />
              ) : (
                <ul className="space-y-2">
                  {proposal.activityLogs.map((log) => (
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

        <aside className="space-y-4 self-start">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle>Сводка</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] text-muted-foreground">Статус предложения</span>
                <StatusBadge kind="proposal" value={proposal.status} />
              </div>
              <InfoRow label="Текущая редакция">
                <span className="text-muted-foreground">
                  {currentRevision
                    ? `#${currentRevision.revisionNumber} · ${PROPOSAL_STATUS_LABELS[currentRevision.status]}`
                    : "—"}
                </span>
              </InfoRow>
              <InfoRow label="Ответственный">
                <span className="text-muted-foreground">{proposal.createdBy?.name ?? "—"}</span>
              </InfoRow>
              <InfoRow label="Создано">
                <span className="text-muted-foreground">
                  {formatDateTime(proposal.createdAt)}
                </span>
              </InfoRow>
              <InfoRow label="Обновлено">
                <span className="text-muted-foreground">
                  {formatDateTime(proposal.updatedAt)}
                </span>
              </InfoRow>
              {order ? (
                <InfoRow label="Заказ">
                  <span className="font-medium text-ink">{order.number}</span>
                </InfoRow>
              ) : null}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex-row items-center justify-between space-y-0 pb-3">
              <CardTitle>История редакций</CardTitle>
              <span className="inline-flex items-center gap-1 rounded-full border border-border/70 bg-muted/40 px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                <Clock className="h-3 w-3" aria-hidden="true" />
                {proposal.revisions.length}
              </span>
            </CardHeader>
            <CardContent className="space-y-2">
              {proposal.revisions.map((revision) => {
                const isSelected = revision.id === selectedRevision.id;

                return (
                  <Link
                    key={revision.id}
                    href={`/proposals/${proposal.id}?revision=${revision.revisionNumber}`}
                    className={`block rounded-xl border p-3 transition-colors ${
                      isSelected
                        ? "border-primary/30 bg-primary/[0.04]"
                        : "border-border/70 bg-white/60 hover:border-primary/20 hover:bg-white"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[12px] font-semibold text-ink">
                        Редакция #{revision.revisionNumber}
                        {revision.id === currentRevision?.id ? " · текущая" : ""}
                      </span>
                      <StatusBadge kind="proposal" value={revision.status} />
                    </div>
                    <div className="mt-1.5 flex items-center justify-between text-[11px] text-muted-foreground">
                      <span>
                        {revision.issuedAt
                          ? formatDate(revision.issuedAt)
                          : `создана ${formatDate(revision.createdAt)}`}
                      </span>
                      <span className="font-medium tabular-nums text-ink">
                        {formatMoney(revision.totalAmount, revision.currency)}
                      </span>
                    </div>
                  </Link>
                );
              })}
            </CardContent>
          </Card>

          <Card className="border-primary/[0.12] bg-primary/[0.03]">
            <CardContent className="p-4">
              <div className="flex items-start gap-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white text-primary shadow-soft">
                  <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                </span>
                <div>
                  <p className="text-[12px] font-semibold text-ink">
                    Неизменяемая редакция
                  </p>
                  <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                    Выпущенная редакция хранит снимок реквизитов клиента и состава позиций.
                    Для изменений создайте новую редакцию.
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

function SnapshotCard({ snapshot }: { snapshot: ProposalClientSnapshot }) {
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
          <EmptyRow icon={User} text="В редакции не сохранены реквизиты клиента." />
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
            <CardTitle>Клиент на момент выпуска</CardTitle>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              Снимок реквизитов, зафиксированный в редакции
            </p>
          </div>
        </div>
        <span className="rounded-full border border-border/70 bg-muted/40 px-2.5 py-1 text-[10px] font-semibold text-muted-foreground">
          {snapshot.type}
        </span>
      </CardHeader>
      <CardContent className="grid gap-5 sm:grid-cols-2">
        {company ? (
          <div className="space-y-3">
            <div>
              <p className="text-[14px] font-semibold text-ink">{company.name}</p>
              <p className="mt-0.5 text-[12px] text-muted-foreground">
                {company.legalName || "Юридическое название не указано"}
              </p>
            </div>
            <div className="space-y-2">
              <InfoRow label="ИНН / КПП">
                <span className="tabular-nums text-muted-foreground">
                  {company.inn || "—"} / {company.kpp || "—"}
                </span>
              </InfoRow>
              <InfoRow label="ОГРН">
                <span className="tabular-nums text-muted-foreground">
                  {company.ogrn || "—"}
                </span>
              </InfoRow>
              <IconRow icon={MapPin} label="Юридический адрес">
                <span className="text-muted-foreground">{company.legalAddress || "—"}</span>
              </IconRow>
              <IconRow icon={MapPin} label="Фактический адрес">
                <span className="text-muted-foreground">{company.actualAddress || "—"}</span>
              </IconRow>
              {company.bankName || company.checkingAccount ? (
                <IconRow icon={Landmark} label="Банковские реквизиты">
                  <span className="text-muted-foreground">
                    {[
                      company.bankName,
                      company.bik ? `БИК ${company.bik}` : null,
                      company.checkingAccount ? `р/с ${company.checkingAccount}` : null,
                      company.correspondentAccount
                        ? `к/с ${company.correspondentAccount}`
                        : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </IconRow>
              ) : null}
            </div>
          </div>
        ) : null}

        {contact ? (
          <div className="space-y-3">
            <div>
              <p className="flex items-center gap-1.5 text-[14px] font-semibold text-ink">
                <User className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                {contact.name}
              </p>
              <p className="mt-0.5 text-[12px] text-muted-foreground">
                {contact.position || "Должность не указана"}
              </p>
            </div>
            <div className="space-y-2">
              <IconRow icon={Mail} label="Email">
                {contact.email ? (
                  <span className="break-all text-muted-foreground">{contact.email}</span>
                ) : (
                  <span className="text-muted-foreground">—</span>
                )}
              </IconRow>
              <IconRow icon={Phone} label="Телефон">
                <span className="text-muted-foreground">{contact.phone || "—"}</span>
              </IconRow>
              <IconRow icon={MapPin} label="Адрес">
                <span className="text-muted-foreground">{contact.address || "—"}</span>
              </IconRow>
              {contact.inn ? (
                <InfoRow label="ИНН контакта">
                  <span className="tabular-nums text-muted-foreground">{contact.inn}</span>
                </InfoRow>
              ) : null}
            </div>
          </div>
        ) : null}

        {company?.email || company?.phone ? (
          <div className="sm:col-span-2 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border/60 pt-3 text-[12px] text-muted-foreground">
            {company.email ? (
              <span className="inline-flex items-center gap-1.5">
                <Mail className="h-3.5 w-3.5" aria-hidden="true" />
                {company.email}
              </span>
            ) : null}
            {company.phone ? (
              <span className="inline-flex items-center gap-1.5">
                <Phone className="h-3.5 w-3.5" aria-hidden="true" />
                {company.phone}
              </span>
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
