"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  CalendarClock,
  CheckCircle2,
  CircleSlash,
  Lock,
  PlayCircle,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import type { OrderStatusValue } from "@/lib/constants";

type OrderTransition = {
  status: OrderStatusValue;
  label: string;
  description: string;
  danger?: boolean;
  icon: React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
};

const TRANSITIONS: Record<OrderStatusValue, OrderTransition[]> = {
  NEW: [
    {
      status: "IN_PROGRESS",
      label: "Взять в работу",
      description:
        "Заказ перейдёт в работу. Коммерческие данные, суммы и состав позиций не изменяются.",
      icon: PlayCircle,
    },
    {
      status: "CANCELLED",
      label: "Отменить заказ",
      description:
        "Заказ будет отменён. Вернуть отменённый заказ в работу нельзя.",
      danger: true,
      icon: XCircle,
    },
  ],
  IN_PROGRESS: [
    {
      status: "COMPLETED",
      label: "Завершить заказ",
      description:
        "Заказ будет отмечен выполненным. Статус станет терминальным и больше не изменится.",
      icon: CheckCircle2,
    },
    {
      status: "CANCELLED",
      label: "Отменить заказ",
      description:
        "Заказ будет отменён. Вернуть отменённый заказ в работу нельзя.",
      danger: true,
      icon: XCircle,
    },
  ],
  COMPLETED: [],
  CANCELLED: [],
};

type OrderDetailActionsProps = {
  orderId: string;
  orderNumber: string;
  status: OrderStatusValue;
  dueDate: string | null;
  canManage: boolean;
};

async function patchOrder(
  orderId: string,
  body: Record<string, unknown>,
): Promise<{ ok: boolean; message?: string }> {
  const response = await fetch(`/api/orders/${orderId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  const parsed = (await response.json().catch(() => null)) as
    | { error?: { message?: string } }
    | null;

  if (!response.ok) {
    return {
      ok: false,
      message: parsed?.error?.message || "Не удалось обновить заказ",
    };
  }

  return { ok: true };
}

export function OrderDetailActions({
  orderId,
  orderNumber,
  status,
  dueDate,
  canManage,
}: OrderDetailActionsProps) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingTransition, setPendingTransition] =
    useState<OrderTransition | null>(null);
  const [dueDateOpen, setDueDateOpen] = useState(false);
  const [dueDateValue, setDueDateValue] = useState(dueDate ?? "");

  const transitions = canManage ? TRANSITIONS[status] : [];

  function resetFeedback() {
    setError(null);
  }

  function openTransition(transition: OrderTransition) {
    resetFeedback();
    setPendingTransition(transition);
  }

  function openDueDateDialog() {
    resetFeedback();
    setDueDateValue(dueDate ?? "");
    setDueDateOpen(true);
  }

  async function submitTransition() {
    if (!pendingTransition || busy) {
      return;
    }

    setBusy(true);
    resetFeedback();

    try {
      const result = await patchOrder(orderId, {
        status: pendingTransition.status,
      });

      if (!result.ok) {
        setError(result.message ?? "Не удалось изменить статус заказа");
        toast.error(result.message ?? "Не удалось изменить статус заказа");
        return;
      }

      toast.success("Статус заказа обновлён");
      setPendingTransition(null);
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function submitDueDate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (busy) {
      return;
    }

    setBusy(true);
    resetFeedback();

    try {
      const result = await patchOrder(orderId, {
        dueDate: dueDateValue.trim() ? dueDateValue.trim() : null,
      });

      if (!result.ok) {
        setError(result.message ?? "Не удалось изменить срок выполнения");
        toast.error(result.message ?? "Не удалось изменить срок выполнения");
        return;
      }

      toast.success("Срок выполнения обновлён");
      setDueDateOpen(false);
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col items-stretch gap-2 sm:flex-row sm:flex-wrap sm:items-center">
      {canManage ? (
        <Button size="sm" variant="outline" onClick={openDueDateDialog}>
          <CalendarClock className="h-3.5 w-3.5" aria-hidden="true" />
          {dueDate ? "Изменить срок" : "Указать срок"}
        </Button>
      ) : (
        <span className="inline-flex items-center gap-1.5 rounded-full border border-border/70 bg-muted/40 px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
          <Lock className="h-3 w-3" aria-hidden="true" />
          Менять статус может менеджер или администратор
        </span>
      )}

      {transitions.map((transition) => {
        const Icon = transition.icon;

        return (
          <Button
            key={transition.status}
            size="sm"
            variant={transition.danger ? "outline" : "default"}
            onClick={() => openTransition(transition)}
            disabled={busy}
          >
            <Icon className="h-3.5 w-3.5" aria-hidden />
            {transition.label}
          </Button>
        );
      })}

      {status === "COMPLETED" ? (
        <span className="inline-flex items-center gap-1.5 rounded-full border border-success/30 bg-success/10 px-2.5 py-1 text-[11px] font-medium text-success">
          <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
          Заказ завершён
        </span>
      ) : null}

      {status === "CANCELLED" ? (
        <span className="inline-flex items-center gap-1.5 rounded-full border border-border/70 bg-muted/40 px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
          <CircleSlash className="h-3 w-3" aria-hidden="true" />
          Заказ отменён
        </span>
      ) : null}

      <Dialog
        open={pendingTransition !== null}
        onOpenChange={(open) => {
          if (!open && !busy) {
            setPendingTransition(null);
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {pendingTransition?.label}?
            </DialogTitle>
            <DialogDescription>
              {pendingTransition?.description} Заказ {orderNumber}.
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
              onClick={() => setPendingTransition(null)}
              disabled={busy}
            >
              Отмена
            </Button>
            <Button
              type="button"
              variant={pendingTransition?.danger ? "destructive" : "default"}
              onClick={submitTransition}
              disabled={busy}
            >
              {busy ? "Сохранение…" : "Подтвердить"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={dueDateOpen} onOpenChange={setDueDateOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Срок выполнения заказа</DialogTitle>
            <DialogDescription>
              Необязательный срок исполнения. Оставьте поле пустым, чтобы убрать срок.
              Суммы и состав заказа не изменяются.
            </DialogDescription>
          </DialogHeader>
          <form className="space-y-4" onSubmit={submitDueDate}>
            <div className="space-y-1.5">
              <Label htmlFor="order-due-date">Срок выполнения</Label>
              <Input
                id="order-due-date"
                type="date"
                value={dueDateValue}
                onChange={(event) => setDueDateValue(event.target.value)}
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
                onClick={() => setDueDateOpen(false)}
                disabled={busy}
              >
                Отмена
              </Button>
              <Button type="submit" disabled={busy}>
                {busy ? "Сохранение…" : "Сохранить"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
