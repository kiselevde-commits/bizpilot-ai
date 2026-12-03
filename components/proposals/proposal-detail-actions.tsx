"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Edit3,
  FileText,
  Lock,
  Printer,
  RefreshCw,
  ShieldCheck,
  ShoppingBag,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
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
} from "@/components/ui/dialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  ACCEPTANCE_METHODS,
  type AcceptanceMethodValue,
  type ProposalStatusValue,
} from "@/lib/constants";
import {
  ACCEPTANCE_METHOD_LABELS,
  formatDateTimeLocalInput,
} from "@/lib/utils/labels";
import { isValidityExpired } from "@/lib/utils/dates";

type CurrentRevisionInfo = {
  id: string;
  revisionNumber: number;
  status: ProposalStatusValue;
  validUntil: Date | null;
};

type ProposalDetailActionsProps = {
  proposalId: string;
  proposalNumber: string;
  proposalStatus: ProposalStatusValue;
  currentRevision: CurrentRevisionInfo | null;
  selectedRevisionId: string | null;
  order: { id: string; number: string } | null;
  canAccept: boolean;
  canManageOrders: boolean;
  isCurrentView: boolean;
};

async function postJson(
  url: string,
  body?: Record<string, unknown>,
): Promise<{ ok: boolean; message?: string; data?: unknown }> {
  const response = await fetch(url, {
    method: "POST",
    ...(body
      ? {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : {}),
  });

  const parsed = (await response.json().catch(() => null)) as
    | { error?: { message?: string }; data?: unknown }
    | null;

  if (!response.ok) {
    return {
      ok: false,
      message: parsed?.error?.message || "Не удалось выполнить действие",
    };
  }

  return { ok: true, data: parsed?.data };
}

export function ProposalDetailActions({
  proposalId,
  proposalNumber,
  proposalStatus,
  currentRevision,
  selectedRevisionId,
  order,
  canAccept,
  canManageOrders,
  isCurrentView,
}: ProposalDetailActionsProps) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [issueOpen, setIssueOpen] = useState(false);
  const [acceptOpen, setAcceptOpen] = useState(false);
  const [declineOpen, setDeclineOpen] = useState(false);
  const [expireOpen, setExpireOpen] = useState(false);
  const [orderOpen, setOrderOpen] = useState(false);
  const [acceptedAt, setAcceptedAt] = useState("");
  const [method, setMethod] = useState<AcceptanceMethodValue>("IN_PERSON");
  const [comment, setComment] = useState("");
  const [confirmationUrl, setConfirmationUrl] = useState("");
  const [declineReason, setDeclineReason] = useState("");

  const revisionStatus = currentRevision?.status ?? proposalStatus;
  const printRevisionId = selectedRevisionId ?? currentRevision?.id ?? null;
  const isDraft = revisionStatus === "DRAFT";
  const isIssued = revisionStatus === "ISSUED";
  const isAccepted = revisionStatus === "ACCEPTED";
  const canCreateRevision = Boolean(currentRevision) && !isDraft && !order;
  const canExpireNow =
    Boolean(currentRevision?.validUntil) &&
    isValidityExpired(currentRevision?.validUntil ?? null, new Date());
  const expireHint = currentRevision?.validUntil
    ? "Срок действия ещё не истёк"
    : "В редакции не указан срок действия";

  function resetFeedback() {
    setError(null);
  }

  async function runAction(
    url: string,
    body: Record<string, unknown> | undefined,
    successMessage: string,
    onDone?: (data: unknown) => void,
  ) {
    if (busy) {
      return;
    }

    setBusy(true);
    resetFeedback();

    try {
      const result = await postJson(url, body);

      if (!result.ok) {
        setError(result.message ?? "Не удалось выполнить действие");
        toast.error(result.message ?? "Не удалось выполнить действие");
        return;
      }

      toast.success(successMessage);
      setIssueOpen(false);
      setAcceptOpen(false);
      setDeclineOpen(false);
      setExpireOpen(false);
      setOrderOpen(false);

      if (onDone) {
        onDone(result.data);
      } else {
        router.refresh();
      }
    } finally {
      setBusy(false);
    }
  }

  function handleIssue() {
    runAction(`/api/proposals/${proposalId}/issue`, undefined, "Предложение выпущено");
  }

  function handleAccept(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();

    runAction(
      `/api/proposals/${proposalId}/accept`,
      {
        ...(currentRevision ? { revisionId: currentRevision.id } : {}),
        ...(acceptedAt ? { acceptedAt } : {}),
        method,
        comment: comment.trim() || null,
        confirmationUrl: confirmationUrl.trim() || null,
      },
      "Принятие предложения зафиксировано",
    );
  }

  function handleDecline(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (!declineReason.trim()) {
      setError("Укажите причину отклонения");
      return;
    }

    runAction(
      `/api/proposals/${proposalId}/decline`,
      {
        ...(currentRevision ? { revisionId: currentRevision.id } : {}),
        reason: declineReason.trim(),
      },
      "Предложение отклонено",
    );
  }

  function handleExpire() {
    runAction(
      `/api/proposals/${proposalId}/expire`,
      currentRevision ? { revisionId: currentRevision.id } : {},
      "Срок действия предложения завершён",
    );
  }

  function handleNewRevision() {
    runAction(
      `/api/proposals/${proposalId}/revisions`,
      undefined,
      "Создана новая редакция",
      () => {
        router.push(`/proposals/${proposalId}/edit`);
        router.refresh();
      },
    );
  }

  function handleCreateOrder() {
    if (!currentRevision) {
      return;
    }

    runAction(
      "/api/orders",
      { proposalId, revisionId: currentRevision.id },
      "Заказ создан",
      (data) => {
        const createdId =
          data && typeof data === "object" && "id" in data &&
          typeof (data as { id?: unknown }).id === "string"
            ? (data as { id: string }).id
            : null;

        if (createdId) {
          router.push(`/orders/${createdId}`);
        } else {
          router.push("/orders");
        }

        router.refresh();
      },
    );
  }

  function openOrderDialog() {
    resetFeedback();
    setOrderOpen(true);
  }

  function openAcceptDialog() {
    setAcceptedAt(formatDateTimeLocalInput(new Date()));
    setMethod("IN_PERSON");
    setComment("");
    setConfirmationUrl("");
    resetFeedback();
    setAcceptOpen(true);
  }

  function openDeclineDialog() {
    setDeclineReason("");
    resetFeedback();
    setDeclineOpen(true);
  }

  function openExpireDialog() {
    if (!canExpireNow) {
      toast.error(expireHint);
      return;
    }

    resetFeedback();
    setExpireOpen(true);
  }

  return (
    <div className="flex flex-col items-stretch gap-2 sm:flex-row sm:flex-wrap sm:items-center">
      {isDraft ? (
        <>
          <Button asChild size="sm" variant="outline">
            <Link href={`/proposals/${proposalId}/edit`}>
              <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
              Редактировать черновик
            </Link>
          </Button>
          <Button size="sm" onClick={() => setIssueOpen(true)}>
            <ClipboardCheck className="h-3.5 w-3.5" aria-hidden="true" />
            Выпустить предложение
          </Button>
        </>
      ) : null}

      {canCreateRevision ? (
        <Button
          size="sm"
          variant={isAccepted && !order && canManageOrders ? "outline" : "default"}
          disabled={busy}
          onClick={handleNewRevision}
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          Создать новую редакцию
        </Button>
      ) : null}

      {isIssued && canAccept ? (
        <>
          <Button size="sm" onClick={openAcceptDialog}>
            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
            Зафиксировать принятие
          </Button>
          <Button size="sm" variant="outline" onClick={openDeclineDialog}>
            <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
            Отклонить
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={openExpireDialog}
            disabled={!canExpireNow}
            title={canExpireNow ? undefined : expireHint}
          >
            <Clock className="h-3.5 w-3.5" aria-hidden="true" />
            Истёк срок
          </Button>
        </>
      ) : null}

      {isIssued && !canAccept ? (
        <span className="inline-flex items-center gap-1.5 rounded-full border border-border/70 bg-muted/40 px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
          <Lock className="h-3 w-3" aria-hidden="true" />
          Принятие фиксирует менеджер или администратор
        </span>
      ) : null}

      {isAccepted && order ? (
        canManageOrders ? (
          <Link
            href={`/orders/${order.id}`}
            className="inline-flex items-center gap-1.5 rounded-full border border-border/70 bg-muted/40 px-2.5 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:border-primary/30 hover:text-primary"
          >
            <ShoppingBag className="h-3 w-3" aria-hidden="true" />
            Заказ №{order.number}
          </Link>
        ) : (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-border/70 bg-muted/40 px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
            <ShoppingBag className="h-3 w-3" aria-hidden="true" />
            Заказ №{order.number}
          </span>
        )
      ) : null}

      {isAccepted && !order && canManageOrders ? (
        <Button size="sm" onClick={openOrderDialog}>
          <ShoppingBag className="h-3.5 w-3.5" aria-hidden="true" />
          Создать заказ
        </Button>
      ) : null}

      {isAccepted && !order && !canManageOrders ? (
        <span className="inline-flex items-center gap-1.5 rounded-full border border-border/70 bg-muted/40 px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
          <ShieldCheck className="h-3 w-3" aria-hidden="true" />
          Заказ оформляет менеджер или администратор
        </span>
      ) : null}

      {isCurrentView && error ? (
        <Alert variant="destructive" className="w-full sm:order-last">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      {printRevisionId ? (
        <Button asChild size="sm" variant="secondary" className="sm:ml-auto">
          <Link href={`/proposals/${proposalId}/print?revisionId=${printRevisionId}`}>
            <Printer className="h-3.5 w-3.5" aria-hidden="true" />
            Печать / PDF
          </Link>
        </Button>
      ) : null}

      <Dialog open={issueOpen} onOpenChange={setIssueOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Выпустить коммерческое предложение?</DialogTitle>
            <DialogDescription>
              После выпуска редакция фиксируется: реквизиты клиента и состав позиций
              сохраняются в неизменном виде. Редактирование станет недоступно.
            </DialogDescription>
          </DialogHeader>
          {error ? (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setIssueOpen(false)} disabled={busy}>
              Отмена
            </Button>
            <Button onClick={handleIssue} disabled={busy}>
              {busy ? "Выпуск…" : "Выпустить"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={acceptOpen} onOpenChange={setAcceptOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Зафиксировать принятие КП</DialogTitle>
            <DialogDescription>
              Укажите способ и момент подтверждения. Принятие фиксируется в истории
              предложения и доступно только менеджеру или администратору.
            </DialogDescription>
          </DialogHeader>
          <form className="space-y-4" onSubmit={handleAccept}>
            <div className="space-y-1.5">
              <Label htmlFor="accept-accepted-at">Дата и время принятия</Label>
              <Input
                id="accept-accepted-at"
                type="datetime-local"
                value={acceptedAt}
                onChange={(event) => setAcceptedAt(event.target.value)}
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="accept-method">Способ подтверждения</Label>
              <Select
                id="accept-method"
                value={method}
                onChange={(event) =>
                  setMethod(event.target.value as AcceptanceMethodValue)
                }
              >
                {ACCEPTANCE_METHODS.map((value) => (
                  <option key={value} value={value}>
                    {ACCEPTANCE_METHOD_LABELS[value]}
                  </option>
                ))}
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="accept-comment">Комментарий</Label>
              <Textarea
                id="accept-comment"
                value={comment}
                onChange={(event) => setComment(event.target.value)}
                maxLength={2000}
                rows={2}
                placeholder="Например: согласовано с финансовым директором клиента"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="accept-confirmation-url">Ссылка на подтверждение</Label>
              <Input
                id="accept-confirmation-url"
                value={confirmationUrl}
                onChange={(event) => setConfirmationUrl(event.target.value)}
                maxLength={500}
                placeholder="https://… или реквизиты письма"
              />
            </div>
            {error ? (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            ) : null}
            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                onClick={() => setAcceptOpen(false)}
                disabled={busy}
              >
                Отмена
              </Button>
              <Button type="submit" disabled={busy}>
                {busy ? "Сохранение…" : "Подтвердить принятие"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={declineOpen} onOpenChange={setDeclineOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Отклонить предложение</DialogTitle>
            <DialogDescription>
              Укажите причину — она сохранится в предложении и истории изменений.
            </DialogDescription>
          </DialogHeader>
          <form className="space-y-4" onSubmit={handleDecline}>
            <div className="space-y-1.5">
              <Label htmlFor="decline-reason">Причина отклонения</Label>
              <Textarea
                id="decline-reason"
                value={declineReason}
                onChange={(event) => setDeclineReason(event.target.value)}
                maxLength={2000}
                rows={3}
                required
              />
            </div>
            {error ? (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            ) : null}
            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                onClick={() => setDeclineOpen(false)}
                disabled={busy}
              >
                Отмена
              </Button>
              <Button type="submit" variant="destructive" disabled={busy}>
                {busy ? "Сохранение…" : "Отклонить"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={expireOpen} onOpenChange={setExpireOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Отметить срок действия истёкшим?</DialogTitle>
            <DialogDescription>
              Предложение получит статус «Истекло». Позже можно создать новую редакцию
              с актуальными условиями.
            </DialogDescription>
          </DialogHeader>
          {error ? (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setExpireOpen(false)} disabled={busy}>
              Отмена
            </Button>
            <Button variant="destructive" onClick={handleExpire} disabled={busy}>
              {busy ? "Сохранение…" : "Истёк срок"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={orderOpen} onOpenChange={setOrderOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Создать заказ из принятого КП?</DialogTitle>
            <DialogDescription>
              Заказ будет создан из принятой редакции
              {currentRevision ? ` #${currentRevision.revisionNumber}` : ""} предложения{" "}
              {proposalNumber}. Реквизиты клиента, состав позиций, скидки, налоги и суммы
              копируются без изменений. Ручное редактирование позиций или сумм заказа
              недоступно.
            </DialogDescription>
          </DialogHeader>
          {error ? (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={() => setOrderOpen(false)}
              disabled={busy}
            >
              Отмена
            </Button>
            <Button type="button" onClick={handleCreateOrder} disabled={busy}>
              {busy ? "Создание…" : "Подтвердить создание заказа"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {!isCurrentView ? (
        <p className="w-full text-[11px] text-muted-foreground sm:order-last">
          Действия применяются к текущей редакции предложения.
        </p>
      ) : null}

      {isIssued && canAccept ? (
        <p className="w-full text-[11px] text-muted-foreground sm:order-last">
          <AlertTriangle className="mr-1 inline h-3 w-3 align-[-2px]" aria-hidden="true" />
          Принятие и отклонение фиксируются ответственным сотрудником без автоматических
          действий.
        </p>
      ) : null}

      {isAccepted ? (
        <p className="flex w-full items-center gap-1.5 text-[11px] text-muted-foreground sm:order-last">
          <FileText className="h-3 w-3" aria-hidden="true" />
          Предложение принято. Дальнейшие изменения возможны только через новую редакцию.
        </p>
      ) : null}
    </div>
  );
}
