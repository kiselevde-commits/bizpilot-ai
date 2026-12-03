import "server-only";
import { getCompany } from "@/services/company.service";
import { requireUser } from "@/lib/auth/session";
import { canDelete } from "@/lib/auth/roles";
import { notFound } from "next/navigation";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { CompanyForm } from "@/components/companies/company-form";
import { PageHeader } from "@/components/layout/page-header";

export default async function CompaniesEditPage({
  params,
}: Readonly<{
  params: Promise<{ id: string }>;
}>) {
  const { id } = await params;
  const user = await requireUser();

  const company = await getCompany(user, id);

  if (!company) {
    notFound();
  }

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        eyebrow="Edit company"
        title="Редактировать организацию"
        description={company.name}
        actions={
          <Link
            href={`/companies/${company.id}`}
            className="inline-flex items-center gap-1.5 text-[12px] font-medium text-muted-foreground transition-colors hover:text-primary"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            Назад к организации
          </Link>
        }
      />
      <CompanyForm
        mode="edit"
        companyId={company.id}
        canDelete={canDelete(user.role)}
        initialData={{
          name: company.name,
          legalName: company.legalName,
          inn: company.inn,
          kpp: company.kpp,
          ogrn: company.ogrn,
          email: company.email,
          phone: company.phone,
          website: company.website,
          legalAddress: company.legalAddress,
          actualAddress: company.actualAddress,
          bankName: company.bankName,
          bik: company.bik,
          correspondentAccount: company.correspondentAccount,
          checkingAccount: company.checkingAccount,
          notes: company.notes,
          status: company.status,
        }}
      />
    </div>
  );
}
