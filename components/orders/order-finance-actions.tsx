"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Banknote, HandCoins, Receipt, Undo2 } from "lucide-react";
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
  PAYMENT_METHOD_LABELS,
  formatDateTimeLocalInput,
} from "@/lib/utils/labels";
import { formatMoney } from "@/lib/utils/money";
import type { Currency, PaymentMethod } from "@prisma/client";

/**
 * Selectable payment row for the refund dialog. Only payments that still have a
 * positive refundable remainder are passed in, so the operator cannot pick a
 * fully refunded payment.
 */
export type RefundablePaymentOption = {
  id: string;
  amount: string;
  currency: Currency;
  paidAt: string;
  method: PaymentMethod;
  refundableAmount: string;
};

type PaymentMethodValue = keyof typeof PAYMENT_METHOD_LABELS;

const PAYMENT_METHOD_ORDER: PaymentMethodValue[] = [
  "BANK_TRANSFER",
  "CARD",
  "CASH",
  "OTHER",
];

type OrderFinanceActionsProps = {
  orderId: string;
  orderNumber: string;
  currency: Currency;
  outstandingAmount: string;
  canRecordPayment: boolean;
  canRecordRefund: boolean;
  refundablePayments: RefundablePaymentOption[];
};

type SubmitResult = { ok: true } | { ok: false; message: string };

async function postJson(url: string, body: Record<string, unknown>): Promise<SubmitResult> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  const parsed = (await response.json().catch(() => null)) as
    | { error?: { message?: string } }
    | null;

  if (!response.ok) {
    return {
      ok: false,
      message: parsed?.error?.message || "Не удалось сохранить операцию",
    };
  }

  return { ok: true };
}

/**
 * Converts a datetime-local value into an ISO string. An empty value falls back
 * to the current time, which is the accepted default for both operations.
 */
function toIsoDateTime(value: string): string {
  if (!value.trim()) {
    return new Date().toISOString();
  }

  const parsed = new Date(value);

  return Number.isNaN(parsed.getTime()) ? new Date().toISOString() : parsed.toISOString();
}

export function OrderFinanceActions({
  orderId,
  orderNumber,
  currency,
  outstandingAmount,
  canRecordPayment,
  canRecordRefund,
  refundablePayments,
}: OrderFinanceActionsProps) {
  const router = useRouter();

  const [paymentOpen, setPaymentOpen] = useState(false);
  const [paymentBusy, setPaymentBusy] = useState(false);
  const [paymentError, setPaymentError] = useState<string | null>(null);
  const [paymentAmount, setPaymentAmount] = useState("");
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethodValue>("BANK_TRANSFER");
  const [paymentPaidAt, setPaymentPaidAt] = useState(() =>
    formatDateTimeLocalInput(new Date()),
  );
  const [paymentComment, setPaymentComment] = useState("");

  const [refundOpen, setRefundOpen] = useState(false);
  const [refundBusy, setRefundBusy] = useState(false);
  const [refundError, setRefundError] = useState<string | null>(null);
  const [refundPaymentId, setRefundPaymentId] = useState(
    refundablePayments[0]?.id ?? "",
  );
  const [refundAmount, setRefundAmount] = useState(refundablePayments[0]?.refundableAmount ?? "");
  const [refundReason, setRefundReason] = useState("");
  const [refundComment, setRefundComment] = useState("");
  const [refundRefundedAt, setRefundRefundedAt] = useState(() =>
    formatDateTimeLocalInput(new Date()),
  );

  if (!canRecordPayment && !canRecordRefund) {
    return null;
  }

  function openPaymentDialog() {
    setPaymentError(null);
    setPaymentAmount(
      Number(outstandingAmount) > 0 ? outstandingAmount : "",
    );
    setPaymentMethod("BANK_TRANSFER");
    setPaymentPaidAt(formatDateTimeLocalInput(new Date()));
    setPaymentComment("");
    setPaymentOpen(true);
  }

  function openRefundDialog() {
    const first = refundablePayments[0];

    setRefundError(null);
    setRefundPaymentId(first?.id ?? "");
    setRefundAmount(first?.refundableAmount ?? "");
    setRefundReason("");
    setRefundComment("");
    setRefundRefundedAt(formatDateTimeLocalInput(new Date()));
    setRefundOpen(true);
  }

  function handleRefundPaymentChange(paymentId: string) {
    setRefundPaymentId(paymentId);

    const selected = refundablePayments.find((payment) => payment.id === paymentId);
    setRefundAmount(selected?.refundableAmount ?? "");
  }

  async function submitPayment(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (paymentBusy) {
      return;
    }

    setPaymentBusy(true);
    setPaymentError(null);

    try {
      const result = await postJson(`/api/orders/${orderId}/payments`, {
        amount: paymentAmount.trim(),
        paidAt: toIsoDateTime(paymentPaidAt),
        method: paymentMethod,
        comment: paymentComment.trim() ? paymentComment.trim() : undefined,
      });

      if (!result.ok) {
        setPaymentError(result.message);
        toast.error(result.message);
        return;
      }

      toast.success("Платёж зарегистрирован");
      setPaymentOpen(false);
      router.refresh();
    } finally {
      setPaymentBusy(false);
    }
  }

  async function submitRefund(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (refundBusy) {
      return;
    }

    if (!refundPaymentId) {
      setRefundError("Выберите платёж для возврата");
      return;
    }

    setRefundBusy(true);
    setRefundError(null);

    try {
      const result = await postJson(`/api/payments/${refundPaymentId}/refunds`, {
        amount: refundAmount.trim(),
        reason: refundReason.trim(),
        comment: refundComment.trim() ? refundComment.trim() : undefined,
        refundedAt: toIsoDateTime(refundRefundedAt),
      });

      if (!result.ok) {
        setRefundError(result.message);
        toast.error(result.message);
        return;
      }

      toast.success("Возврат оформлен");
      setRefundOpen(false);
      router.refresh();
    } finally {
      setRefundBusy(false);
    }
  }

  return (
    <div className="flex flex-col items-stretch gap-2 sm:flex-row sm:flex-wrap sm:items-center">
      {canRecordPayment ? (
        <Button size="sm" variant="outline" onClick={openPaymentDialog}>
          <Banknote className="h-3.5 w-3.5" aria-hidden="true" />
          Зарегистрировать платёж
        </Button>
      ) : null}

      {canRecordRefund ? (
        <Button
          size="sm"
          variant="outline"
          onClick={openRefundDialog}
          disabled={refundablePayments.length === 0}
        >
          <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
          Оформить возврат
        </Button>
      ) : null}

      <Dialog open={paymentOpen} onOpenChange={setPaymentOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Новый платёж</DialogTitle>
            <DialogDescription>
              Платёж по заказу {orderNumber}. Остаток к оплате{" "}
              {formatMoney(outstandingAmount, currency)}.
            </DialogDescription>
          </DialogHeader>
          <form className="space-y-4" onSubmit={submitPayment}>
            <div className="space-y-1.5">
              <Label htmlFor="payment-amount">Сумма</Label>
              <Input
                id="payment-amount"
                inputMode="decimal"
                autoComplete="off"
                placeholder="0,00"
                value={paymentAmount}
                onChange={(event) => setPaymentAmount(event.target.value)}
                disabled={paymentBusy}
                required
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="payment-method">Способ оплаты</Label>
              <Select
                id="payment-method"
                value={paymentMethod}
                onChange={(event) =>
                  setPaymentMethod(event.target.value as PaymentMethodValue)
                }
                disabled={paymentBusy}
              >
                {PAYMENT_METHOD_ORDER.map((method) => (
                  <option key={method} value={method}>
                    {PAYMENT_METHOD_LABELS[method]}
                  </option>
                ))}
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="payment-paid-at">Дата и время оплаты</Label>
              <Input
                id="payment-paid-at"
                type="datetime-local"
                value={paymentPaidAt}
                onChange={(event) => setPaymentPaidAt(event.target.value)}
                disabled={paymentBusy}
                required
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="payment-comment">Комментарий</Label>
              <Textarea
                id="payment-comment"
                className="min-h-20"
                value={paymentComment}
                onChange={(event) => setPaymentComment(event.target.value)}
                disabled={paymentBusy}
                placeholder="Необязательно"
              />
            </div>

            {paymentError ? (
              <Alert variant="destructive">
                <AlertDescription>{paymentError}</AlertDescription>
              </Alert>
            ) : null}

            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                onClick={() => setPaymentOpen(false)}
                disabled={paymentBusy}
              >
                Отмена
              </Button>
              <Button type="submit" disabled={paymentBusy}>
                <Receipt className="h-3.5 w-3.5" aria-hidden="true" />
                {paymentBusy ? "Сохранение…" : "Зарегистрировать"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={refundOpen} onOpenChange={setRefundOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Возврат по платежу</DialogTitle>
            <DialogDescription>
              Возврат уменьшает оплаченную сумму заказа {orderNumber} и меняет статус
              оплаты. Операция необратима.
            </DialogDescription>
          </DialogHeader>
          <form className="space-y-4" onSubmit={submitRefund}>
            <div className="space-y-1.5">
              <Label htmlFor="refund-payment">Платёж</Label>
              <Select
                id="refund-payment"
                value={refundPaymentId}
                onChange={(event) => handleRefundPaymentChange(event.target.value)}
                disabled={refundBusy || refundablePayments.length === 0}
              >
                {refundablePayments.length === 0 ? (
                  <option value="">Нет платежей с доступной суммой</option>
                ) : null}
                {refundablePayments.map((payment) => (
                  <option key={payment.id} value={payment.id}>
                    {formatMoney(payment.amount, payment.currency)} ·{" "}
                    {PAYMENT_METHOD_LABELS[payment.method]} · доступно{" "}
                    {formatMoney(payment.refundableAmount, payment.currency)}
                  </option>
                ))}
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="refund-amount">Сумма возврата</Label>
              <Input
                id="refund-amount"
                inputMode="decimal"
                autoComplete="off"
                placeholder="0,00"
                value={refundAmount}
                onChange={(event) => setRefundAmount(event.target.value)}
                disabled={refundBusy}
                required
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="refund-reason">Причина возврата</Label>
              <Input
                id="refund-reason"
                value={refundReason}
                onChange={(event) => setRefundReason(event.target.value)}
                disabled={refundBusy}
                placeholder="Например, отказ клиента"
                required
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="refund-refunded-at">Дата и время возврата</Label>
              <Input
                id="refund-refunded-at"
                type="datetime-local"
                value={refundRefundedAt}
                onChange={(event) => setRefundRefundedAt(event.target.value)}
                disabled={refundBusy}
                required
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="refund-comment">Комментарий</Label>
              <Textarea
                id="refund-comment"
                className="min-h-20"
                value={refundComment}
                onChange={(event) => setRefundComment(event.target.value)}
                disabled={refundBusy}
                placeholder="Необязательно"
              />
            </div>

            {refundError ? (
              <Alert variant="destructive">
                <AlertDescription>{refundError}</AlertDescription>
              </Alert>
            ) : null}

            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                onClick={() => setRefundOpen(false)}
                disabled={refundBusy}
              >
                Отмена
              </Button>
              <Button
                type="submit"
                variant="outline"
                disabled={refundBusy || refundablePayments.length === 0}
              >
                <HandCoins className="h-3.5 w-3.5" aria-hidden="true" />
                {refundBusy ? "Сохранение…" : "Оформить возврат"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
