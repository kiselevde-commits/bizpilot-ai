export type ProposalCompanySnapshot = {
  id: string;
  name: string;
  legalName: string | null;
  inn: string | null;
  kpp: string | null;
  ogrn: string | null;
  legalAddress: string | null;
  actualAddress: string | null;
  bankName: string | null;
  bik: string | null;
  checkingAccount: string | null;
  correspondentAccount: string | null;
  email: string | null;
  phone: string | null;
};

export type ProposalContactSnapshot = {
  id: string;
  name: string;
  position: string | null;
  inn: string | null;
  address: string | null;
  email: string | null;
  phone: string | null;
};

export type ProposalClientSnapshot = {
  type: "B2B" | "B2C";
  company: ProposalCompanySnapshot | null;
  contact: ProposalContactSnapshot | null;
};

type CompanySnapshotSource = {
  id: string;
  name: string;
  legalName?: string | null;
  inn?: string | null;
  kpp?: string | null;
  ogrn?: string | null;
  legalAddress?: string | null;
  actualAddress?: string | null;
  bankName?: string | null;
  bik?: string | null;
  checkingAccount?: string | null;
  correspondentAccount?: string | null;
  email?: string | null;
  phone?: string | null;
};

type ContactSnapshotSource = {
  id: string;
  name: string;
  position?: string | null;
  inn?: string | null;
  address?: string | null;
  email?: string | null;
  phone?: string | null;
};

export function buildCompanySnapshot(company: CompanySnapshotSource): ProposalCompanySnapshot {
  return {
    id: company.id,
    name: company.name,
    legalName: company.legalName ?? null,
    inn: company.inn ?? null,
    kpp: company.kpp ?? null,
    ogrn: company.ogrn ?? null,
    legalAddress: company.legalAddress ?? null,
    actualAddress: company.actualAddress ?? null,
    bankName: company.bankName ?? null,
    bik: company.bik ?? null,
    checkingAccount: company.checkingAccount ?? null,
    correspondentAccount: company.correspondentAccount ?? null,
    email: company.email ?? null,
    phone: company.phone ?? null,
  };
}

export function buildContactSnapshot(contact: ContactSnapshotSource): ProposalContactSnapshot {
  return {
    id: contact.id,
    name: contact.name,
    position: contact.position ?? null,
    inn: contact.inn ?? null,
    address: contact.address ?? null,
    email: contact.email ?? null,
    phone: contact.phone ?? null,
  };
}

export function buildProposalClientSnapshot(
  company: CompanySnapshotSource | null,
  contact: ContactSnapshotSource | null,
): ProposalClientSnapshot {
  return {
    type: company ? "B2B" : "B2C",
    company: company ? buildCompanySnapshot(company) : null,
    contact: contact ? buildContactSnapshot(contact) : null,
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readString(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];

  return typeof value === "string" && value.length > 0 ? value : null;
}

/**
 * Safely reads an immutable client snapshot stored as JSON. Unknown or partial
 * payloads degrade to empty requisites instead of throwing during rendering.
 */
export function parseProposalClientSnapshot(value: unknown): ProposalClientSnapshot {
  const record = asRecord(value);
  const companyRecord = asRecord(record?.company);
  const contactRecord = asRecord(record?.contact);

  const companyId = companyRecord ? readString(companyRecord, "id") : null;
  const companyName = companyRecord ? readString(companyRecord, "name") : null;

  const company: ProposalCompanySnapshot | null =
    companyRecord && companyId && companyName
      ? {
          id: companyId,
          name: companyName,
          legalName: readString(companyRecord, "legalName"),
          inn: readString(companyRecord, "inn"),
          kpp: readString(companyRecord, "kpp"),
          ogrn: readString(companyRecord, "ogrn"),
          legalAddress: readString(companyRecord, "legalAddress"),
          actualAddress: readString(companyRecord, "actualAddress"),
          bankName: readString(companyRecord, "bankName"),
          bik: readString(companyRecord, "bik"),
          checkingAccount: readString(companyRecord, "checkingAccount"),
          correspondentAccount: readString(companyRecord, "correspondentAccount"),
          email: readString(companyRecord, "email"),
          phone: readString(companyRecord, "phone"),
        }
      : null;

  const contactId = contactRecord ? readString(contactRecord, "id") : null;
  const contactName = contactRecord ? readString(contactRecord, "name") : null;

  const contact: ProposalContactSnapshot | null =
    contactRecord && contactId && contactName
      ? {
          id: contactId,
          name: contactName,
          position: readString(contactRecord, "position"),
          inn: readString(contactRecord, "inn"),
          address: readString(contactRecord, "address"),
          email: readString(contactRecord, "email"),
          phone: readString(contactRecord, "phone"),
        }
      : null;

  const storedType = record?.type === "B2B" || record?.type === "B2C" ? record.type : null;

  return {
    type: storedType ?? (company ? "B2B" : "B2C"),
    company,
    contact,
  };
}
