import { listProposalClientOptions } from "@/services/proposal.service";
import { requireUser } from "@/lib/auth/session";
import { PageHeader } from "@/components/layout/page-header";
import { ProposalBuilder } from "@/components/proposals/proposal-builder";

export const metadata = { title: "Новое предложение" };

export default async function ProposalsNewPage({
  searchParams,
}: Readonly<{
  searchParams: Promise<{ companyId?: string; contactId?: string }>;
}>) {
  const user = await requireUser();
  const params = await searchParams;
  const { companies, contacts } = await listProposalClientOptions(user);

  const companyId = companies.some((company) => company.id === params.companyId)
    ? params.companyId
    : undefined;
  const contactId = contacts.some((contact) => contact.id === params.contactId)
    ? params.contactId
    : undefined;

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="New commercial proposal"
        title="Новое предложение"
        description="Соберите состав работ, условия оплаты и выпустите редакцию для клиента."
      />
      <ProposalBuilder
        mode="create"
        defaultCurrency={user.workspaceDefaultCurrency ?? "RUB"}
        companies={companies}
        contacts={contacts}
        initialData={{ companyId, contactId }}
      />
    </div>
  );
}
