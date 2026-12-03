import "server-only";
import { getCurrentUser } from "@/lib/auth/session";
import { getProposal } from "@/services/proposal.service";
import { parseProposalClientSnapshot } from "@/lib/utils/proposal-snapshot";
import {
  ACCEPTANCE_METHOD_LABELS,
  formatDate,
  formatDateTime,
  formatQuantity,
} from "@/lib/utils/labels";
import { formatMoney } from "@/lib/utils/money";
import { notFound, redirect } from "next/navigation";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { PrintButton } from "@/components/proposals/print-button";

export const metadata = { title: "Печать предложения" };

export default async function ProposalPrintPage({
  params,
  searchParams,
}: Readonly<{
  params: Promise<{ id: string }>;
  searchParams: Promise<{ revisionId?: string }>;
}>) {
  const user = await getCurrentUser();

  if (!user) {
    redirect("/login");
  }

  const { id } = await params;
  const query = await searchParams;
  const proposal = await getProposal(user, id);

  if (!proposal) {
    notFound();
  }

  const revision = query.revisionId
    ? proposal.revisions.find((item) => item.id === query.revisionId) ?? null
    : proposal.currentRevision;

  if (!revision) {
    notFound();
  }

  const snapshot = parseProposalClientSnapshot(revision.clientSnapshot);
  const acceptance = revision.acceptance;
  const taxLabel =
    revision.taxMode === "INCLUDED"
      ? "НДС включён в сумму"
      : revision.taxMode === "EXCLUDED"
        ? "НДС сверх суммы"
        : "Налог";

  return (
    <div className="min-h-screen bg-muted/40 print:bg-white">
      <div className="sticky top-0 z-10 border-b border-border/70 bg-white/90 backdrop-blur print:hidden">
        <div className="mx-auto flex w-full max-w-[210mm] flex-wrap items-center justify-between gap-3 px-4 py-3">
          <Link
            href={`/proposals/${proposal.id}`}
            className="inline-flex items-center gap-1.5 text-[12px] font-medium text-muted-foreground transition-colors hover:text-primary"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            Назад к КП
          </Link>
          <div className="flex items-center gap-2">
            <span className="text-[11px] text-muted-foreground">
              {proposal.number} · редакция #{revision.revisionNumber}
            </span>
            <PrintButton />
          </div>
        </div>
      </div>

      <article className="mx-auto my-6 w-full max-w-[210mm] bg-white p-6 text-ink shadow-soft sm:p-10 print:my-0 print:max-w-none print:p-0 print:shadow-none">
        <header className="flex flex-col gap-4 border-b border-ink/15 pb-6 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-muted-foreground">
              Поставщик
            </p>
            <p className="mt-1 text-[16px] font-semibold text-ink">{user.workspaceName}</p>
            <p className="mt-1 max-w-[70mm] text-[11px] leading-relaxed text-muted-foreground">
              Рабочее пространство BizPilot AI
            </p>
          </div>
          <div className="text-left sm:text-right">
            <p className="text-[11px] uppercase tracking-[0.14em] text-muted-foreground">
              Коммерческое предложение
            </p>
            <h1 className="mt-1 text-[16px] font-semibold leading-snug text-ink">
              № {proposal.number}
            </h1>
            <p className="mt-0.5 text-[12px] text-muted-foreground">
              Редакция #{revision.revisionNumber}
            </p>
          </div>
        </header>

        <section className="mt-6 grid gap-6 sm:grid-cols-2">
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
              Клиент
            </p>
            <p className="mt-1.5 text-[14px] font-semibold text-ink">
              {snapshot.company?.name ??
                snapshot.contact?.name ??
                "Клиент не указан"}
            </p>
            {snapshot.company ? (
              <div className="mt-1.5 space-y-0.5 text-[11px] leading-relaxed text-muted-foreground">
                {snapshot.company.legalName ? <p>{snapshot.company.legalName}</p> : null}
                <p>
                  ИНН {snapshot.company.inn || "—"} · КПП {snapshot.company.kpp || "—"}
                </p>
                <p>ОГРН {snapshot.company.ogrn || "—"}</p>
                <p>{snapshot.company.legalAddress || "Адрес не указан"}</p>
                <p>
                  {[snapshot.company.email, snapshot.company.phone]
                    .filter(Boolean)
                    .join(" · ") || "Контакты организации не указаны"}
                </p>
              </div>
            ) : null}
            {snapshot.contact ? (
              <div className="mt-2 space-y-0.5 text-[11px] leading-relaxed text-muted-foreground">
                <p>
                  Контактное лицо: {snapshot.contact.name}
                  {snapshot.contact.position ? `, ${snapshot.contact.position}` : ""}
                </p>
                <p>
                  {[snapshot.contact.email, snapshot.contact.phone]
                    .filter(Boolean)
                    .join(" · ") || "Контакты не указаны"}
                </p>
              </div>
            ) : null}
          </div>
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
              Условия документа
            </p>
            <div className="mt-1.5 space-y-1 text-[11px] leading-relaxed text-muted-foreground">
              <p>Дата выпуска: {formatDate(revision.issueDate)}</p>
              <p>
                Действительно до:{" "}
                {revision.validUntil ? formatDate(revision.validUntil) : "не указано"}
              </p>
              <p>Валюта документа: {revision.currency}</p>
              <p>
                Статус редакции:{" "}
                {revision.status === "DRAFT"
                  ? "черновик"
                  : revision.status === "ISSUED"
                    ? "выпущена"
                    : revision.status === "ACCEPTED"
                      ? "принята"
                      : revision.status === "DECLINED"
                        ? "отклонена"
                        : "истекла"}
              </p>
            </div>
          </div>
        </section>

        <section className="mt-7">
          <h2 className="text-[17px] font-semibold leading-snug tracking-[-0.01em] text-ink">
            {revision.title}
          </h2>
          {revision.description ? (
            <p className="mt-1.5 whitespace-pre-wrap text-[12px] leading-relaxed text-muted-foreground">
              {revision.description}
            </p>
          ) : null}
        </section>

        <section className="mt-6">
          <table className="w-full border-collapse text-[11px]">
            <thead>
              <tr className="border-y border-ink/20 bg-muted/40 text-left">
                <th className="w-8 px-2 py-2 text-center font-semibold">№</th>
                <th className="px-2 py-2 font-semibold">Наименование и описание</th>
                <th className="w-12 px-2 py-2 text-center font-semibold">Ед.</th>
                <th className="w-16 px-2 py-2 text-right font-semibold">Кол-во</th>
                <th className="w-24 px-2 py-2 text-right font-semibold">Цена</th>
                <th className="w-16 px-2 py-2 text-right font-semibold">Скидка</th>
                <th className="w-28 px-2 py-2 text-right font-semibold">Сумма</th>
              </tr>
            </thead>
            <tbody>
              {revision.items.map((item) => (
                <tr key={item.id} className="border-b border-ink/10 align-top">
                  <td className="px-2 py-2 text-center tabular-nums text-muted-foreground">
                    {item.position}
                  </td>
                  <td className="px-2 py-2">
                    <p className="font-medium text-ink">{item.name}</p>
                    {item.description ? (
                      <p className="mt-0.5 whitespace-pre-wrap text-[10px] leading-relaxed text-muted-foreground">
                        {item.description}
                      </p>
                    ) : null}
                  </td>
                  <td className="px-2 py-2 text-center text-muted-foreground">{item.unit}</td>
                  <td className="px-2 py-2 text-right tabular-nums text-muted-foreground">
                    {formatQuantity(item.quantity)}
                  </td>
                  <td className="px-2 py-2 text-right tabular-nums text-muted-foreground">
                    {formatMoney(item.unitPrice, revision.currency)}
                  </td>
                  <td className="px-2 py-2 text-right tabular-nums text-muted-foreground">
                    {item.discountPercent.isZero()
                      ? "—"
                      : `${formatQuantity(item.discountPercent)}%`}
                  </td>
                  <td className="px-2 py-2 text-right font-medium tabular-nums text-ink">
                    {formatMoney(item.lineTotal, revision.currency)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <section className="mt-4 flex justify-end">
          <div className="w-full max-w-[80mm] space-y-1.5">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-muted-foreground">Подитог</span>
              <span className="tabular-nums text-ink">
                {formatMoney(revision.subtotalAmount, revision.currency)}
              </span>
            </div>
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-muted-foreground">Скидка</span>
              <span className="tabular-nums text-ink">
                {formatMoney(revision.discountAmount, revision.currency)}
              </span>
            </div>
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-muted-foreground">{taxLabel}</span>
              <span className="tabular-nums text-ink">
                {formatMoney(revision.taxAmount, revision.currency)}
              </span>
            </div>
            <div className="mt-1 flex items-center justify-between border-t border-ink/20 pt-2">
              <span className="text-[12px] font-semibold text-ink">ИТОГО</span>
              <span className="text-[14px] font-semibold tabular-nums text-ink">
                {formatMoney(revision.totalAmount, revision.currency)}
              </span>
            </div>
          </div>
        </section>

        {revision.paymentTerms || revision.notes ? (
          <section className="mt-7 grid gap-5 border-t border-ink/15 pt-5 sm:grid-cols-2">
            {revision.paymentTerms ? (
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                  Условия оплаты
                </p>
                <p className="mt-1 whitespace-pre-wrap text-[11px] leading-relaxed text-muted-foreground">
                  {revision.paymentTerms}
                </p>
              </div>
            ) : null}
            {revision.notes ? (
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                  Примечания
                </p>
                <p className="mt-1 whitespace-pre-wrap text-[11px] leading-relaxed text-muted-foreground">
                  {revision.notes}
                </p>
              </div>
            ) : null}
          </section>
        ) : null}

        {acceptance ? (
          <section className="mt-7 rounded-lg border border-ink/25 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[12px] font-semibold text-ink">Принятие предложения</p>
              <p className="text-[11px] text-muted-foreground">
                {ACCEPTANCE_METHOD_LABELS[acceptance.method]}
              </p>
            </div>
            <div className="mt-2 grid gap-1 text-[11px] leading-relaxed text-muted-foreground sm:grid-cols-2">
              <p>Дата и время: {formatDateTime(acceptance.acceptedAt)}</p>
              <p>
                Ответственный: {acceptance.acceptedBy.name}
                {acceptance.acceptedBy.email ? ` (${acceptance.acceptedBy.email})` : ""}
              </p>
              {acceptance.comment ? (
                <p className="sm:col-span-2">Комментарий: {acceptance.comment}</p>
              ) : null}
              {acceptance.confirmationUrl ? (
                <p className="break-all sm:col-span-2">
                  Подтверждение: {acceptance.confirmationUrl}
                </p>
              ) : null}
            </div>
          </section>
        ) : null}

        <footer className="mt-8 border-t border-ink/15 pt-3 text-[10px] text-muted-foreground">
          Сформировано {formatDateTime(new Date())} · {user.workspaceName} · редакция #
          {revision.revisionNumber}
        </footer>
      </article>
    </div>
  );
}
