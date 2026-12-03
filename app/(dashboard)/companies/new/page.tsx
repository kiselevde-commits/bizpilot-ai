import { CompanyForm } from "@/components/companies/company-form";
import { PageHeader } from "@/components/layout/page-header";

export default async function CompaniesNewPage() {
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        eyebrow="New company"
        title="Новая организация"
        description="Добавьте B2B-клиента, его реквизиты и банковские данные."
      />
      <CompanyForm mode="create" />
    </div>
  );
}
