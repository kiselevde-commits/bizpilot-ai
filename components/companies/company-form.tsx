"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  Building2,
  Landmark,
  MapPin,
  Save,
  Trash2,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import { useHydrated } from "@/lib/hooks/use-hydrated";
import { COMPANY_STATUSES } from "@/lib/constants";
import { COMPANY_STATUS_LABELS } from "@/lib/utils/labels";

type CompanyFormProps = {
  initialData?: {
    name: string;
    legalName?: string | null;
    inn?: string | null;
    kpp?: string | null;
    ogrn?: string | null;
    email?: string | null;
    phone?: string | null;
    website?: string | null;
    legalAddress?: string | null;
    actualAddress?: string | null;
    bankName?: string | null;
    bik?: string | null;
    correspondentAccount?: string | null;
    checkingAccount?: string | null;
    notes?: string | null;
    status?: string | null;
  };
  mode: "create" | "edit";
  companyId?: string;
  canDelete?: boolean;
};

type CompanyPayload = {
  name: string;
  legalName: string | null;
  inn: string | null;
  kpp: string | null;
  ogrn: string | null;
  email: string | null;
  phone: string | null;
  website: string | null;
  legalAddress: string | null;
  actualAddress: string | null;
  bankName: string | null;
  bik: string | null;
  correspondentAccount: string | null;
  checkingAccount: string | null;
  notes: string | null;
  status: string | undefined;
};

function readPayload(formData: FormData): CompanyPayload {
  const value = (key: string) => (formData.get(key) as string) || null;

  return {
    name: String(formData.get("name") ?? ""),
    legalName: value("legalName"),
    inn: value("inn"),
    kpp: value("kpp"),
    ogrn: value("ogrn"),
    email: value("email"),
    phone: value("phone"),
    website: value("website"),
    legalAddress: value("legalAddress"),
    actualAddress: value("actualAddress"),
    bankName: value("bankName"),
    bik: value("bik"),
    correspondentAccount: value("correspondentAccount"),
    checkingAccount: value("checkingAccount"),
    notes: value("notes"),
    status: (formData.get("status") as string) || undefined,
  };
}

export function CompanyForm({
  initialData,
  mode,
  companyId,
  canDelete = false,
}: CompanyFormProps) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const hydrated = useHydrated();

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (!hydrated) {
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const payload = readPayload(new FormData(event.currentTarget));
      const res = await fetch(
        mode === "create" ? "/api/companies" : `/api/companies/${companyId}`,
        {
          method: mode === "create" ? "POST" : "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
      );

      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as
          | { error?: { message?: string } }
          | null;
        throw new Error(body?.error?.message || "Ошибка сохранения организации");
      }

      const body = (await res.json().catch(() => null)) as
        | { data?: { id?: string } }
        | null;
      const targetId = body?.data?.id ?? companyId ?? "";

      toast.success(mode === "create" ? "Организация создана" : "Организация обновлена");
      router.replace(targetId ? `/companies/${targetId}` : "/companies");
      router.refresh();
    } catch (err) {
      const message = err instanceof Error ? err.message : "Ошибка сохранения";
      setError(message);
      toast.error(message);
    } finally {
      setLoading(false);
    }
  }

  async function handleDelete() {
    if (!companyId) {
      return;
    }

    setDeleting(true);

    try {
      const res = await fetch(`/api/companies/${companyId}`, { method: "DELETE" });

      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as
          | { error?: { message?: string } }
          | null;
        throw new Error(body?.error?.message || "Не удалось удалить организацию");
      }

      toast.success("Организация удалена");
      setConfirmOpen(false);
      router.replace("/companies");
      router.refresh();
    } catch (err) {
      const message = err instanceof Error ? err.message : "Не удалось удалить организацию";
      toast.error(message);
    } finally {
      setDeleting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} data-hydrated={hydrated} className="space-y-4">
      {error ? (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-xl border border-destructive/20 bg-destructive/[0.06] p-4 text-[13px] text-destructive"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <p>{error}</p>
        </div>
      ) : null}

      <Card>
        <CardHeader className="flex-row items-center gap-2.5 space-y-0 pb-4">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-aqua/10 text-aqua">
            <Building2 className="h-4 w-4" aria-hidden="true" />
          </span>
          <div>
            <CardTitle>Организация</CardTitle>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              Основные данные и статус работы с клиентом
            </p>
          </div>
        </CardHeader>
        <CardContent className="grid gap-4 md:grid-cols-2">
          <div className="flex flex-col gap-1.5 md:col-span-2">
            <Label htmlFor="name">Название</Label>
            <Input
              id="name"
              required
              maxLength={255}
              defaultValue={initialData?.name ?? ""}
              placeholder="ООО «Пример»"
              name="name"
            />
          </div>
          <div className="flex flex-col gap-1.5 md:col-span-2">
            <Label htmlFor="legalName">Юридическое название</Label>
            <Input
              id="legalName"
              maxLength={255}
              defaultValue={initialData?.legalName ?? ""}
              placeholder="Полное наименование по документам"
              name="legalName"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="status">Статус</Label>
            <Select id="status" defaultValue={initialData?.status ?? "ACTIVE"} name="status">
              {COMPANY_STATUSES.map((status) => (
                <option key={status} value={status}>
                  {COMPANY_STATUS_LABELS[status]}
                </option>
              ))}
            </Select>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="inn">ИНН</Label>
            <Input
              id="inn"
              maxLength={20}
              inputMode="numeric"
              defaultValue={initialData?.inn ?? ""}
              placeholder="10 или 12 цифр"
              name="inn"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="kpp">КПП</Label>
            <Input
              id="kpp"
              maxLength={20}
              defaultValue={initialData?.kpp ?? ""}
              placeholder="9 цифр"
              name="kpp"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="ogrn">ОГРН / ОГРНИП</Label>
            <Input
              id="ogrn"
              maxLength={20}
              defaultValue={initialData?.ogrn ?? ""}
              placeholder="13 или 15 цифр"
              name="ogrn"
            />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex-row items-center gap-2.5 space-y-0 pb-4">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <MapPin className="h-4 w-4" aria-hidden="true" />
          </span>
          <div>
            <CardTitle>Контакты и адреса</CardTitle>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              Как связаться с организацией и куда направлять документы
            </p>
          </div>
        </CardHeader>
        <CardContent className="grid gap-4 md:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="email">Email</Label>
            <Input
              id="email"
              type="email"
              maxLength={254}
              defaultValue={initialData?.email ?? ""}
              placeholder="info@example.com"
              name="email"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="phone">Телефон</Label>
            <Input
              id="phone"
              type="tel"
              maxLength={50}
              defaultValue={initialData?.phone ?? ""}
              placeholder="+7 999 999-99-99"
              name="phone"
            />
          </div>
          <div className="flex flex-col gap-1.5 md:col-span-2">
            <Label htmlFor="website">Сайт</Label>
            <Input
              id="website"
              maxLength={255}
              defaultValue={initialData?.website ?? ""}
              placeholder="https://example.com"
              name="website"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="legalAddress">Юридический адрес</Label>
            <Textarea
              id="legalAddress"
              maxLength={500}
              className="min-h-20"
              defaultValue={initialData?.legalAddress ?? ""}
              name="legalAddress"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="actualAddress">Фактический адрес</Label>
            <Textarea
              id="actualAddress"
              maxLength={500}
              className="min-h-20"
              defaultValue={initialData?.actualAddress ?? ""}
              name="actualAddress"
            />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex-row items-center gap-2.5 space-y-0 pb-4">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-iris/10 text-iris">
            <Landmark className="h-4 w-4" aria-hidden="true" />
          </span>
          <div>
            <CardTitle>Банковские реквизиты</CardTitle>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              Используются в предложениях и счетах
            </p>
          </div>
        </CardHeader>
        <CardContent className="grid gap-4 md:grid-cols-2">
          <div className="flex flex-col gap-1.5 md:col-span-2">
            <Label htmlFor="bankName">Банк</Label>
            <Input
              id="bankName"
              maxLength={255}
              defaultValue={initialData?.bankName ?? ""}
              placeholder="Наименование банка"
              name="bankName"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="bik">БИК</Label>
            <Input
              id="bik"
              maxLength={20}
              defaultValue={initialData?.bik ?? ""}
              placeholder="9 цифр"
              name="bik"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="checkingAccount">Расчётный счёт</Label>
            <Input
              id="checkingAccount"
              maxLength={20}
              defaultValue={initialData?.checkingAccount ?? ""}
              placeholder="20 цифр"
              name="checkingAccount"
            />
          </div>
          <div className="flex flex-col gap-1.5 md:col-span-2">
            <Label htmlFor="correspondentAccount">Корреспондентский счёт</Label>
            <Input
              id="correspondentAccount"
              maxLength={20}
              defaultValue={initialData?.correspondentAccount ?? ""}
              placeholder="20 цифр"
              name="correspondentAccount"
            />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-4">
          <CardTitle>Примечания</CardTitle>
          <p className="text-[11px] text-muted-foreground">
            Контекст, который поможет команде в работе с организацией
          </p>
        </CardHeader>
        <CardContent>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="notes">Примечания</Label>
            <Textarea
              id="notes"
              maxLength={5000}
              className="min-h-32"
              defaultValue={initialData?.notes ?? ""}
              placeholder="Дополнительная информация об организации"
              name="notes"
            />
          </div>
        </CardContent>
      </Card>

      <div className="flex flex-col-reverse gap-2 rounded-card border border-border/80 bg-white/70 p-3 shadow-soft backdrop-blur-sm sm:flex-row sm:items-center sm:justify-between">
        <div>
          {mode === "edit" && canDelete && companyId ? (
            <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
              <DialogTrigger asChild>
                <Button type="button" variant="destructive" disabled={loading || deleting}>
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                  Удалить
                </Button>
              </DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Удалить организацию?</DialogTitle>
                  <DialogDescription>
                    Действие необратимо. Организацию нельзя удалить, пока с ней связаны
                    контакты, коммерческие предложения или заказы.
                  </DialogDescription>
                </DialogHeader>
                <DialogFooter className="gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => setConfirmOpen(false)}
                    disabled={deleting}
                  >
                    Отмена
                  </Button>
                  <Button
                    type="button"
                    variant="destructive"
                    onClick={handleDelete}
                    disabled={deleting}
                  >
                    {deleting ? "Удаление…" : "Удалить организацию"}
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          ) : null}
        </div>
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center">
          <Button type="button" variant="ghost" onClick={() => router.back()} disabled={loading}>
            <X className="h-4 w-4" aria-hidden="true" />
            Отмена
          </Button>
          <Button type="submit" disabled={loading || !hydrated}>
            <Save className="h-4 w-4" aria-hidden="true" />
            {loading ? "Сохранение…" : mode === "create" ? "Создать организацию" : "Сохранить"}
          </Button>
        </div>
      </div>
    </form>
  );
}
