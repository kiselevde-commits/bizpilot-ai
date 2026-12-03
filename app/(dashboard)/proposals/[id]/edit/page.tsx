import "server-only";
import { getProposal, listProposalClientOptions } from "@/services/proposal.service";
import { requireUser } from "@/lib/auth/session";
import { notFound, redirect } from "next/navigation";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { PageHeader } from "@/components/layout/page-header";
import { ProposalBuilder } from "@/components/proposals/proposal-builder";

function toDateInput(value: Date | null): string {
  if (!value) {
    return "";
  }

  const pad = (part: number) => String(part).padStart(2, "0");

  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
}

export const metadata = { title: "Редактирование предложения" };

export default async function ProposalEditPage({
  params,
}: Readonly<{
  params: Promise<{ id: string }>;
}>) {
  const { id } = await params;
  const user = await requireUser();

  const proposal = await getProposal(user, id);

  if (!proposal) {
    notFound();
  }

  const revision = proposal.currentRevision;

  if (!revision || revision.status !== "DRAFT") {
    redirect(`/proposals/${proposal.id}`);
  }

  const { companies, contacts } = await listProposalClientOptions(user);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow={`Draft revision #${revision.revisionNumber}`}
        title="Редактировать черновик"
        description={`${proposal.number} · ${proposal.title}`}
        actions={
          <Link
            href={`/proposals/${proposal.id}`}
            className="inline-flex items-center gap-1.5 text-[12px] font-medium text-muted-foreground transition-colors hover:text-primary"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            Назад к предложению
          </Link>
        }
      />
      <ProposalBuilder
        mode="edit"
        proposalId={proposal.id}
        defaultCurrency={proposal.currency}
        companies={companies}
        contacts={contacts}
        initialData={{
          number: proposal.number,
          title: revision.title,
          description: revision.description ?? "",
          currency: revision.currency,
          issueDate: toDateInput(revision.issueDate),
          validUntil: toDateInput(revision.validUntil),
          paymentTerms: revision.paymentTerms ?? "",
          notes: revision.notes ?? "",
          discountType: revision.discountType,
          discountValue: revision.discountValue.toString(),
          taxMode: revision.taxMode,
          taxRate: revision.taxRate.toString(),
          companyId: proposal.companyId ?? "",
          contactId: proposal.contactId ?? "",
          expectedUpdatedAt: revision.updatedAt.toISOString(),
          items: revision.items.map((item) => ({
            name: item.name,
            description: item.description ?? "",
            unit: item.unit,
            quantity: item.quantity.toString(),
            unitPrice: item.unitPrice.toString(),
            discountPercent: item.discountPercent.toString(),
          })),
        }}
      />
    </div>
  );
}
