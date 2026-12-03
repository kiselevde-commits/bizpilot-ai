"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowDown,
  ArrowUp,
  Building2,
  Calculator,
  FileText,
  Info,
  Plus,
  Save,
  Send,
  Trash2,
  User,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  CURRENCIES,
  DISCOUNT_TYPES,
  TAX_MODES,
  type CurrencyValue,
  type DiscountTypeValue,
  type TaxModeValue,
} from "@/lib/constants";
import {
  CURRENCY_LABELS,
  DISCOUNT_TYPE_LABELS,
  TAX_MODE_LABELS,
} from "@/lib/utils/labels";
import {
  calculatePreviewDocumentTotals,
  calculatePreviewLineItem,
  formatPreviewMoney,
} from "@/lib/utils/money-client";
import type {
  ProposalClientOptionCompany,
  ProposalClientOptionContact,
} from "@/services/proposal.service";

const UNITS = ["шт.", "ч.", "усл.", "мес."] as const;

export type ProposalBuilderItem = {
  name: string;
  description: string;
  unit: string;
  quantity: string;
  unitPrice: string;
  discountPercent: string;
};

export type ProposalBuilderInitialData = {
  number?: string;
  title?: string;
  description?: string;
  currency?: CurrencyValue;
  issueDate?: string;
  validUntil?: string;
  paymentTerms?: string;
  notes?: string;
  discountType?: DiscountTypeValue;
  discountValue?: string;
  taxMode?: TaxModeValue;
  taxRate?: string;
  companyId?: string;
  contactId?: string;
  items?: ProposalBuilderItem[];
  /**
   * Server-side version marker (`ProposalRevision.updatedAt`) rendered into the
   * edit form. Echoed back as `expectedUpdatedAt` so the PATCH is rejected with
   * 409 if the draft changed in the meantime.
   */
  expectedUpdatedAt?: string;
};

type FormState = {
  number: string;
  title: string;
  description: string;
  currency: CurrencyValue;
  issueDate: string;
  validUntil: string;
  paymentTerms: string;
  notes: string;
  discountType: DiscountTypeValue;
  discountValue: string;
  taxMode: TaxModeValue;
  taxRate: string;
  companyId: string;
  contactId: string;
  items: ProposalBuilderItem[];
};

type ProposalBuilderProps = {
  mode: "create" | "edit";
  proposalId?: string;
  defaultCurrency: CurrencyValue;
  companies: ProposalClientOptionCompany[];
  contacts: ProposalClientOptionContact[];
  initialData?: ProposalBuilderInitialData;
};

function todayInputValue(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");

  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function createEmptyItem(): ProposalBuilderItem {
  return {
    name: "",
    description: "",
    unit: "шт.",
    quantity: "1",
    unitPrice: "0",
    discountPercent: "0",
  };
}

function buildInitialState(
  defaultCurrency: CurrencyValue,
  initialData?: ProposalBuilderInitialData,
): FormState {
  return {
    number: initialData?.number ?? "",
    title: initialData?.title ?? "",
    description: initialData?.description ?? "",
    currency: initialData?.currency ?? defaultCurrency,
    issueDate: initialData?.issueDate ?? todayInputValue(),
    validUntil: initialData?.validUntil ?? "",
    paymentTerms: initialData?.paymentTerms ?? "",
    notes: initialData?.notes ?? "",
    discountType: initialData?.discountType ?? "NONE",
    discountValue: initialData?.discountValue ?? "0",
    taxMode: initialData?.taxMode ?? "NONE",
    taxRate: initialData?.taxRate ?? "0",
    companyId: initialData?.companyId ?? "",
    contactId: initialData?.contactId ?? "",
    items:
      initialData?.items && initialData.items.length > 0
        ? initialData.items
        : [createEmptyItem()],
  };
}

export function ProposalBuilder({
  mode,
  proposalId,
  defaultCurrency,
  companies,
  contacts,
  initialData,
}: ProposalBuilderProps) {
  const router = useRouter();
  const [form, setForm] = useState<FormState>(() =>
    buildInitialState(defaultCurrency, initialData),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expectedUpdatedAt, setExpectedUpdatedAt] = useState<string | null>(
    initialData?.expectedUpdatedAt ?? null,
  );

  const selectedCompany = useMemo(
    () => companies.find((company) => company.id === form.companyId) ?? null,
    [companies, form.companyId],
  );
  const selectedContact = useMemo(() => {
    const contact = contacts.find((item) => item.id === form.contactId) ?? null;

    return contact &&
      form.companyId &&
      contact.companyId !== form.companyId
      ? null
      : contact;
  }, [contacts, form.companyId, form.contactId]);
  const availableContacts = useMemo(
    () =>
      form.companyId
        ? contacts.filter((contact) => contact.companyId === form.companyId)
        : contacts,
    [contacts, form.companyId],
  );

  useEffect(() => {
    if (!form.companyId || !form.contactId) {
      return;
    }

    const contact = contacts.find((item) => item.id === form.contactId);

    if (!contact || contact.companyId !== form.companyId) {
      setForm((current) =>
        current.contactId === form.contactId
          ? { ...current, contactId: "" }
          : current,
      );
    }
  }, [contacts, form.companyId, form.contactId]);

  const totals = useMemo(() => {
    try {
      return calculatePreviewDocumentTotals({
        items: form.items.map((item) => ({
          quantity: item.quantity || "0",
          unitPrice: item.unitPrice || "0",
          discountPercent: item.discountPercent || "0",
        })),
        discountType: form.discountType,
        discountValue: form.discountValue || "0",
        taxMode: form.taxMode,
        taxRate: form.taxRate || "0",
      });
    } catch {
      return null;
    }
  }, [form.items, form.discountType, form.discountValue, form.taxMode, form.taxRate]);

  function updateField<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  function updateItem(index: number, patch: Partial<ProposalBuilderItem>) {
    setForm((current) => ({
      ...current,
      items: current.items.map((item, itemIndex) =>
        itemIndex === index ? { ...item, ...patch } : item,
      ),
    }));
  }

  function addItem() {
    setForm((current) => ({ ...current, items: [...current.items, createEmptyItem()] }));
  }

  function removeItem(index: number) {
    setForm((current) => ({
      ...current,
      items:
        current.items.length > 1
          ? current.items.filter((_, itemIndex) => itemIndex !== index)
          : current.items,
    }));
  }

  function moveItem(index: number, direction: -1 | 1) {
    setForm((current) => {
      const targetIndex = index + direction;

      if (targetIndex < 0 || targetIndex >= current.items.length) {
        return current;
      }

      const nextItems = [...current.items];
      const currentItem = nextItems[index];
      const targetItem = nextItems[targetIndex];

      if (!currentItem || !targetItem) {
        return current;
      }

      nextItems[index] = targetItem;
      nextItems[targetIndex] = currentItem;

      return { ...current, items: nextItems };
    });
  }

  function lineTotal(item: ProposalBuilderItem): string | null {
    try {
      const calculated = calculatePreviewLineItem({
        quantity: item.quantity || "0",
        unitPrice: item.unitPrice || "0",
        discountPercent: item.discountPercent || "0",
      });

      return formatPreviewMoney(calculated.lineTotal, form.currency);
    } catch {
      return null;
    }
  }

  function buildPayload() {
    return {
      ...(mode === "create" ? { number: form.number.trim() || null } : {}),
      ...(mode === "edit" ? { expectedUpdatedAt } : {}),
      title: form.title.trim(),
      description: form.description.trim() || null,
      companyId: form.companyId || null,
      contactId: form.contactId || null,
      currency: form.currency,
      issueDate: form.issueDate || undefined,
      validUntil: form.validUntil || undefined,
      paymentTerms: form.paymentTerms.trim() || null,
      notes: form.notes.trim() || null,
      discountType: form.discountType,
      discountValue: form.discountValue || "0",
      taxMode: form.taxMode,
      taxRate: form.taxRate || "0",
      items: form.items.map((item) => ({
        name: item.name.trim(),
        description: item.description.trim() || null,
        unit: item.unit,
        quantity: item.quantity || "0",
        unitPrice: item.unitPrice || "0",
        discountPercent: item.discountPercent || "0",
      })),
    };
  }

  async function submit(issueAfterSave: boolean) {
    if (saving) {
      return;
    }

    if (!form.companyId && !form.contactId) {
      setError("Выберите организацию или контактное лицо.");
      toast.error("Укажите клиента предложения");
      return;
    }

    if (mode === "edit" && !expectedUpdatedAt) {
      setError("Не удалось определить версию черновика. Обновите страницу.");
      toast.error("Обновите страницу и повторите попытку");
      return;
    }

    setSaving(true);
    setError(null);

    try {
      const response = await fetch(
        mode === "create" ? "/api/proposals" : `/api/proposals/${proposalId}`,
        {
          method: mode === "create" ? "POST" : "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(buildPayload()),
        },
      );

      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as
          | { error?: { message?: string } }
          | null;
        throw new Error(body?.error?.message || "Не удалось сохранить предложение");
      }

      const body = (await response.json().catch(() => null)) as
        | { data?: { id?: string; proposalId?: string; updatedAt?: string } }
        | null;
      const savedId = mode === "create" ? body?.data?.id : proposalId;

      if (!savedId) {
        throw new Error("Не удалось определить предложение");
      }

      if (mode === "edit" && body?.data?.updatedAt) {
        // Keep the form's version marker in sync so a second save in the same
        // session is checked against the revision just committed by this tab.
        setExpectedUpdatedAt(body.data.updatedAt);
      }

      if (issueAfterSave) {
        const issueResponse = await fetch(`/api/proposals/${savedId}/issue`, {
          method: "POST",
        });

        if (!issueResponse.ok) {
          const issueBody = (await issueResponse.json().catch(() => null)) as
            | { error?: { message?: string } }
            | null;
          throw new Error(issueBody?.error?.message || "Не удалось выпустить предложение");
        }
      }

      toast.success(
        issueAfterSave
          ? "Предложение выпущено"
          : mode === "create"
            ? "Черновик сохранён"
            : "Черновик обновлён",
      );
      router.push(`/proposals/${savedId}`);
      router.refresh();
    } catch (submitError) {
      const message =
        submitError instanceof Error ? submitError.message : "Ошибка сохранения";
      setError(message);
      toast.error(message);
    } finally {
      setSaving(false);
    }
  }

  const isLoading = saving;

  return (
    <div className="space-y-5">
      {error ? (
        <Alert variant="destructive">
          <Info className="h-4 w-4" aria-hidden="true" />
          <AlertTitle>Не удалось сохранить</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="space-y-5">
          <Card>
            <CardHeader className="flex-row items-center gap-2.5 space-y-0 pb-4">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
                <FileText className="h-4 w-4" aria-hidden="true" />
              </span>
              <div>
                <CardTitle>Документ</CardTitle>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  Номер, реквизиты предложения и срок действия
                </p>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="proposal-number">Номер КП</Label>
                  {mode === "create" ? (
                    <Input
                      id="proposal-number"
                      value={form.number}
                      onChange={(event) => updateField("number", event.target.value)}
                      placeholder="Автоматически, например КП-2026-0001"
                      maxLength={64}
                    />
                  ) : (
                    <Input id="proposal-number" value={form.number} readOnly disabled />
                  )}
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="proposal-currency">Валюта</Label>
                  <Select
                    id="proposal-currency"
                    value={form.currency}
                    onChange={(event) =>
                      updateField("currency", event.target.value as CurrencyValue)
                    }
                  >
                    {CURRENCIES.map((currency) => (
                      <option key={currency} value={currency}>
                        {CURRENCY_LABELS[currency]} ({currency})
                      </option>
                    ))}
                  </Select>
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="proposal-title">Название предложения</Label>
                <Input
                  id="proposal-title"
                  value={form.title}
                  onChange={(event) => updateField("title", event.target.value)}
                  placeholder="Например: Внедрение CRM и автоматизация продаж"
                  maxLength={255}
                  required
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="proposal-description">Описание</Label>
                <Textarea
                  id="proposal-description"
                  value={form.description}
                  onChange={(event) => updateField("description", event.target.value)}
                  placeholder="Краткое описание предложения для клиента"
                  maxLength={5000}
                  rows={3}
                />
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="proposal-issue-date">Дата выпуска</Label>
                  <Input
                    id="proposal-issue-date"
                    type="date"
                    value={form.issueDate}
                    onChange={(event) => updateField("issueDate", event.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="proposal-valid-until">Действительно до</Label>
                  <Input
                    id="proposal-valid-until"
                    type="date"
                    value={form.validUntil}
                    onChange={(event) => updateField("validUntil", event.target.value)}
                  />
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex-row items-center gap-2.5 space-y-0 pb-4">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-aqua/10 text-aqua">
                <Building2 className="h-4 w-4" aria-hidden="true" />
              </span>
              <div>
                <CardTitle>Клиент</CardTitle>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  Укажите организацию и/или контактное лицо
                </p>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-4 lg:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="proposal-company">Организация</Label>
                  <Select
                    id="proposal-company"
                    value={form.companyId}
                    onChange={(event) => updateField("companyId", event.target.value)}
                  >
                    <option value="">Не выбрана</option>
                    {companies.map((company) => (
                      <option key={company.id} value={company.id}>
                        {company.name}
                        {company.inn ? ` · ИНН ${company.inn}` : ""}
                      </option>
                    ))}
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="proposal-contact">Контактное лицо</Label>
                  <Select
                    id="proposal-contact"
                    value={form.contactId}
                    onChange={(event) => updateField("contactId", event.target.value)}
                  >
                    <option value="">Не выбрано</option>
                    {availableContacts.map((contact) => {
                      const company = contact.companyId
                        ? companies.find((item) => item.id === contact.companyId)
                        : null;

                      return (
                        <option key={contact.id} value={contact.id}>
                          {contact.name}
                          {company ? ` · ${company.name}` : ""}
                        </option>
                      );
                    })}
                  </Select>
                </div>
              </div>

              {selectedCompany || selectedContact ? (
                <div className="rounded-xl border border-border/70 bg-muted/20 p-4">
                  <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">
                    Предпросмотр реквизитов клиента
                  </p>
                  <div className="mt-3 grid gap-4 sm:grid-cols-2">
                    {selectedCompany ? (
                      <div className="space-y-1 text-[12px]">
                        <p className="flex items-center gap-1.5 font-semibold text-ink">
                          <Building2 className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                          {selectedCompany.name}
                        </p>
                        <p className="text-muted-foreground">
                          {selectedCompany.legalName || "Юридическое название не указано"}
                        </p>
                        <p className="tabular-nums text-muted-foreground">
                          ИНН {selectedCompany.inn || "—"} · КПП {selectedCompany.kpp || "—"}
                        </p>
                        <p className="text-muted-foreground">
                          {selectedCompany.actualAddress ||
                            selectedCompany.legalAddress ||
                            "Адрес не указан"}
                        </p>
                        <p className="text-muted-foreground">
                          {[selectedCompany.email, selectedCompany.phone]
                            .filter(Boolean)
                            .join(" · ") || "Контакты не указаны"}
                        </p>
                      </div>
                    ) : null}
                    {selectedContact ? (
                      <div className="space-y-1 text-[12px]">
                        <p className="flex items-center gap-1.5 font-semibold text-ink">
                          <User className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                          {selectedContact.name}
                        </p>
                        <p className="text-muted-foreground">
                          {selectedContact.position || "Должность не указана"}
                        </p>
                        <p className="text-muted-foreground">
                          {[selectedContact.email, selectedContact.phone]
                            .filter(Boolean)
                            .join(" · ") || "Контакты не указаны"}
                        </p>
                        <p className="text-muted-foreground">
                          {selectedContact.address || "Адрес не указан"}
                        </p>
                      </div>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex-row items-center justify-between space-y-0 pb-4">
              <div className="flex items-center gap-2.5">
                <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-iris/10 text-iris">
                  <Calculator className="h-4 w-4" aria-hidden="true" />
                </span>
                <div>
                  <CardTitle>Позиции</CardTitle>
                  <p className="mt-0.5 text-[11px] text-muted-foreground">
                    {form.items.length} позиций · точный расчёт без округлений в промежуточных суммах
                  </p>
                </div>
              </div>
              <Button type="button" variant="outline" size="sm" onClick={addItem}>
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                Добавить
              </Button>
            </CardHeader>
            <CardContent className="space-y-3">
              {form.items.map((item, index) => (
                <div
                  key={`item-${index}`}
                  className="rounded-xl border border-border/70 bg-white/60 p-3.5"
                >
                  <div className="flex items-start gap-2">
                    <span className="mt-2 inline-flex h-6 min-w-6 items-center justify-center rounded-md bg-muted px-1.5 text-[11px] font-semibold tabular-nums text-muted-foreground">
                      {index + 1}
                    </span>
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <Label htmlFor={`item-name-${index}`}>Наименование</Label>
                      <Input
                        id={`item-name-${index}`}
                        value={item.name}
                        onChange={(event) => updateItem(index, { name: event.target.value })}
                        placeholder="Например: Настройка CRM"
                        maxLength={255}
                      />
                    </div>
                    <div className="flex shrink-0 items-center gap-1 pt-5">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8"
                        aria-label="Переместить позицию выше"
                        disabled={index === 0}
                        onClick={() => moveItem(index, -1)}
                      >
                        <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8"
                        aria-label="Переместить позицию ниже"
                        disabled={index === form.items.length - 1}
                        onClick={() => moveItem(index, 1)}
                      >
                        <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 text-muted-foreground hover:text-destructive"
                        aria-label="Удалить позицию"
                        disabled={form.items.length === 1}
                        onClick={() => removeItem(index)}
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                    </div>
                  </div>

                  <div className="mt-3 space-y-1.5">
                    <Label htmlFor={`item-description-${index}`}>Описание</Label>
                    <Input
                      id={`item-description-${index}`}
                      value={item.description}
                      onChange={(event) =>
                        updateItem(index, { description: event.target.value })
                      }
                      placeholder="Детализация работ или состава услуги"
                      maxLength={2000}
                    />
                  </div>

                  <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-6">
                    <div className="space-y-1.5">
                      <Label htmlFor={`item-unit-${index}`}>Ед.</Label>
                      <Select
                        id={`item-unit-${index}`}
                        value={item.unit}
                        onChange={(event) => updateItem(index, { unit: event.target.value })}
                      >
                        {UNITS.map((unit) => (
                          <option key={unit} value={unit}>
                            {unit}
                          </option>
                        ))}
                      </Select>
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor={`item-quantity-${index}`}>Кол-во</Label>
                      <Input
                        id={`item-quantity-${index}`}
                        inputMode="decimal"
                        value={item.quantity}
                        onChange={(event) =>
                          updateItem(index, { quantity: event.target.value })
                        }
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor={`item-price-${index}`}>Цена</Label>
                      <Input
                        id={`item-price-${index}`}
                        inputMode="decimal"
                        value={item.unitPrice}
                        onChange={(event) =>
                          updateItem(index, { unitPrice: event.target.value })
                        }
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor={`item-discount-${index}`}>Скидка, %</Label>
                      <Input
                        id={`item-discount-${index}`}
                        inputMode="decimal"
                        value={item.discountPercent}
                        onChange={(event) =>
                          updateItem(index, { discountPercent: event.target.value })
                        }
                      />
                    </div>
                    <div className="col-span-2 space-y-1.5">
                      <Label>Сумма</Label>
                      <div className="flex h-10 items-center justify-end rounded-field border border-border/60 bg-muted/30 px-3 text-[13px] font-semibold tabular-nums text-ink">
                        {lineTotal(item) ?? "—"}
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex-row items-center gap-2.5 space-y-0 pb-4">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                <Info className="h-4 w-4" aria-hidden="true" />
              </span>
              <div>
                <CardTitle>Скидка, налог и условия</CardTitle>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  Документная скидка и НДС применяются ко всем позициям
                </p>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="proposal-discount-type">Тип скидки</Label>
                  <Select
                    id="proposal-discount-type"
                    value={form.discountType}
                    onChange={(event) =>
                      updateField("discountType", event.target.value as DiscountTypeValue)
                    }
                  >
                    {DISCOUNT_TYPES.map((type) => (
                      <option key={type} value={type}>
                        {DISCOUNT_TYPE_LABELS[type]}
                      </option>
                    ))}
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="proposal-discount-value">
                    {form.discountType === "PERCENT" ? "Скидка, %" : "Скидка, сумма"}
                  </Label>
                  <Input
                    id="proposal-discount-value"
                    inputMode="decimal"
                    value={form.discountValue}
                    disabled={form.discountType === "NONE"}
                    onChange={(event) =>
                      updateField("discountValue", event.target.value)
                    }
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="proposal-tax-mode">Налог</Label>
                  <Select
                    id="proposal-tax-mode"
                    value={form.taxMode}
                    onChange={(event) =>
                      updateField("taxMode", event.target.value as TaxModeValue)
                    }
                  >
                    {TAX_MODES.map((mode) => (
                      <option key={mode} value={mode}>
                        {TAX_MODE_LABELS[mode]}
                      </option>
                    ))}
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="proposal-tax-rate">Ставка, %</Label>
                  <Input
                    id="proposal-tax-rate"
                    inputMode="decimal"
                    value={form.taxRate}
                    disabled={form.taxMode === "NONE"}
                    onChange={(event) => updateField("taxRate", event.target.value)}
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="proposal-payment-terms">Условия оплаты</Label>
                <Textarea
                  id="proposal-payment-terms"
                  value={form.paymentTerms}
                  onChange={(event) => updateField("paymentTerms", event.target.value)}
                  placeholder="Например: 50% предоплата, 50% после сдачи работ"
                  maxLength={2000}
                  rows={2}
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="proposal-notes">Примечания</Label>
                <Textarea
                  id="proposal-notes"
                  value={form.notes}
                  onChange={(event) => updateField("notes", event.target.value)}
                  placeholder="Дополнительные условия или комментарии для клиента"
                  maxLength={5000}
                  rows={2}
                />
              </div>
            </CardContent>
          </Card>
        </div>

        <aside className="space-y-4 self-start xl:sticky xl:top-6">
          <Card className="border-primary/[0.12] bg-primary/[0.02]">
            <CardHeader className="pb-3">
              <CardTitle>Итоги</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2.5">
              <div className="flex items-center justify-between text-[12px]">
                <span className="text-muted-foreground">Подитог позиций</span>
                <span className="font-medium tabular-nums text-ink">
                  {totals ? formatPreviewMoney(totals.subtotalAmount, form.currency) : "—"}
                </span>
              </div>
              <div className="flex items-center justify-between text-[12px]">
                <span className="text-muted-foreground">Скидка</span>
                <span className="font-medium tabular-nums text-ink">
                  {totals ? formatPreviewMoney(totals.discountAmount, form.currency) : "—"}
                </span>
              </div>
              <div className="flex items-center justify-between text-[12px]">
                <span className="text-muted-foreground">
                  {form.taxMode === "INCLUDED"
                    ? "НДС включён"
                    : form.taxMode === "EXCLUDED"
                      ? "НДС сверху"
                      : "Налог"}
                </span>
                <span className="font-medium tabular-nums text-ink">
                  {totals ? formatPreviewMoney(totals.taxAmount, form.currency) : "—"}
                </span>
              </div>
              <div className="mt-1 flex items-center justify-between border-t border-border/70 pt-3">
                <span className="text-[13px] font-semibold text-ink">Итого к оплате</span>
                <span className="text-[16px] font-semibold tabular-nums text-primary">
                  {totals ? formatPreviewMoney(totals.totalAmount, form.currency) : "—"}
                </span>
              </div>
              {!totals ? (
                <p className="rounded-lg bg-warning/10 px-2.5 py-2 text-[11px] leading-relaxed text-muted-foreground">
                  Проверьте количество, цены и скидки: значения должны быть неотрицательными,
                  количество — больше нуля.
                </p>
              ) : null}
            </CardContent>
          </Card>

          <Card>
            <CardContent className="space-y-2.5 p-5">
              <Button
                type="button"
                className="w-full"
                disabled={isLoading}
                onClick={() => submit(false)}
              >
                <Save className="h-4 w-4" aria-hidden="true" />
                {saving ? "Сохранение…" : "Сохранить черновик"}
              </Button>
              <Button
                type="button"
                variant="outline"
                className="w-full"
                disabled={isLoading}
                onClick={() => submit(true)}
              >
                <Send className="h-4 w-4" aria-hidden="true" />
                Сохранить и выпустить КП
              </Button>
              <p className="pt-1 text-[11px] leading-relaxed text-muted-foreground">
                После выпуска редакция фиксируется и становится недоступной для
                редактирования. Для изменений создайте новую редакцию.
              </p>
            </CardContent>
          </Card>
        </aside>
      </div>
    </div>
  );
}
