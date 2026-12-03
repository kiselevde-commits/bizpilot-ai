import { ContactForm } from "@/components/contacts/contact-form";
import { PageHeader } from "@/components/layout/page-header";
import { requireUser } from "@/lib/auth/session";
import { listWorkspaceCompaniesSimple } from "@/services/company.service";

export default async function ContactsNewPage({
  searchParams,
}: Readonly<{
  searchParams: Promise<{ companyId?: string }>;
}>) {
  const user = await requireUser();
  const params = await searchParams;
  const companies = await listWorkspaceCompaniesSimple(user);
  const initialCompanyId = companies.some((company) => company.id === params.companyId)
    ? params.companyId
    : null;

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        eyebrow="New contact"
        title="Новый контакт"
        description="Добавьте клиента в CRM, чтобы связывать его с заявками и задачами."
      />
      <ContactForm
        mode="create"
        companies={companies}
        initialData={{ name: "", companyId: initialCompanyId ?? "" }}
      />
    </div>
  );
}
