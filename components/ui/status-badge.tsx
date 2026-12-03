import * as React from "react";
import type { AIAnalysisStatus } from "@prisma/client";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils/cn";
import {
  AUTOMATION_STATUS_LABELS,
  COMPANY_STATUS_LABELS,
  CONTACT_STATUS_LABELS,
  INTEGRATION_STATUS_LABELS,
  LEAD_STATUS_LABELS,
  ORDER_STATUS_LABELS,
  PAYMENT_STATUS_LABELS,
  PRIORITY_LABELS,
  PROPOSAL_STATUS_LABELS,
  TASK_STATUS_LABELS,
} from "@/lib/utils/labels";

export type StatusBadgeKind =
  | "lead"
  | "task"
  | "contact"
  | "priority"
  | "automation"
  | "integration"
  | "analysis"
  | "company"
  | "proposal"
  | "order"
  | "payment";

type Tone =
  | "default"
  | "secondary"
  | "destructive"
  | "success"
  | "warning"
  | "outline"
  | "brand"
  | "indigo"
  | "violet"
  | "teal"
  | "iris"
  | "aqua";

const TONES: Record<StatusBadgeKind, Record<string, Tone>> = {
  lead: {
    NEW: "default",
    ANALYZING: "violet",
    QUALIFIED: "teal",
    IN_PROGRESS: "indigo",
    WAITING: "warning",
    CONVERTED: "success",
    REJECTED: "destructive",
  },
  task: {
    TODO: "secondary",
    IN_PROGRESS: "default",
    DONE: "success",
    CANCELLED: "outline",
  },
  contact: {
    NEW: "default",
    ACTIVE: "success",
    INACTIVE: "secondary",
  },
  priority: {
    LOW: "secondary",
    MEDIUM: "default",
    HIGH: "warning",
    URGENT: "destructive",
  },
  automation: {
    PENDING: "warning",
    SENT: "default",
    DELIVERED: "success",
    FAILED: "destructive",
    RETRYING: "warning",
  },
  integration: {
    NOT_CONFIGURED: "secondary",
    ACTIVE: "success",
    ERROR: "destructive",
  },
  analysis: {
    SUCCESS: "success",
    FAILED: "destructive",
  },
  company: {
    ACTIVE: "success",
    INACTIVE: "secondary",
  },
  proposal: {
    DRAFT: "secondary",
    ISSUED: "default",
    ACCEPTED: "success",
    DECLINED: "destructive",
    EXPIRED: "outline",
  },
  order: {
    NEW: "default",
    IN_PROGRESS: "indigo",
    COMPLETED: "success",
    CANCELLED: "outline",
  },
  payment: {
    UNPAID: "warning",
    PARTIALLY_PAID: "indigo",
    PAID: "success",
    REFUNDED: "violet",
  },
};

const ANALYSIS_STATUS_LABELS: Record<AIAnalysisStatus, string> = {
  SUCCESS: "Успешно",
  FAILED: "Ошибка",
};

const LABELS: Record<StatusBadgeKind, Record<string, string>> = {
  lead: LEAD_STATUS_LABELS,
  task: TASK_STATUS_LABELS,
  contact: CONTACT_STATUS_LABELS,
  priority: PRIORITY_LABELS,
  automation: AUTOMATION_STATUS_LABELS,
  integration: INTEGRATION_STATUS_LABELS,
  analysis: ANALYSIS_STATUS_LABELS,
  company: COMPANY_STATUS_LABELS,
  proposal: PROPOSAL_STATUS_LABELS,
  order: ORDER_STATUS_LABELS,
  payment: PAYMENT_STATUS_LABELS,
};

export function StatusBadge({
  kind,
  value,
  label,
  className,
  dot = true,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & {
  kind: StatusBadgeKind;
  value: string | null | undefined;
  label?: React.ReactNode;
  dot?: boolean;
}) {
  const key = value ?? "";
  const tone = TONES[kind][key] ?? "outline";
  const text = label ?? LABELS[kind][key] ?? (value || "—");

  return (
    <Badge variant={tone} className={cn("gap-1.5", className)} {...props}>
      {dot ? (
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" aria-hidden="true" />
      ) : null}
      {text}
    </Badge>
  );
}
