import { describe, expect, it } from "vitest";
import {
  AI_ANALYSIS_STATUSES,
  AUTOMATION_EVENT_STATUSES,
  COMPANY_STATUSES,
  CONTACT_STATUSES,
  INTEGRATION_STATUSES,
  LEAD_STATUSES,
  ORDER_STATUSES,
  PAYMENT_STATUSES,
  PRIORITIES,
  PROPOSAL_STATUSES,
  TASK_STATUSES,
} from "@/lib/constants";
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

type LabelsCheck = {
  name: string;
  keys: readonly string[];
  labels: Record<string, string>;
};

const CASES: LabelsCheck[] = [
  { name: "lead", keys: LEAD_STATUSES, labels: LEAD_STATUS_LABELS },
  { name: "task", keys: TASK_STATUSES, labels: TASK_STATUS_LABELS },
  { name: "contact", keys: CONTACT_STATUSES, labels: CONTACT_STATUS_LABELS },
  { name: "priority", keys: PRIORITIES, labels: PRIORITY_LABELS },
  { name: "automation", keys: AUTOMATION_EVENT_STATUSES, labels: AUTOMATION_STATUS_LABELS },
  { name: "integration", keys: INTEGRATION_STATUSES, labels: INTEGRATION_STATUS_LABELS },
  { name: "company", keys: COMPANY_STATUSES, labels: COMPANY_STATUS_LABELS },
  { name: "proposal", keys: PROPOSAL_STATUSES, labels: PROPOSAL_STATUS_LABELS },
  { name: "order", keys: ORDER_STATUSES, labels: ORDER_STATUS_LABELS },
  { name: "payment", keys: PAYMENT_STATUSES, labels: PAYMENT_STATUS_LABELS },
];

describe("status labels consistency", () => {
  for (const { name, keys, labels } of CASES) {
    it(`${name}: набор ключей совпадает с enum и все подписи непустые`, () => {
      expect(Object.keys(labels).sort()).toEqual([...keys].sort());

      for (const key of keys) {
        const label = labels[key] ?? "";
        expect(typeof label, `${name}.${key}`).toBe("string");
        expect(label.trim().length, `${name}.${key}`).toBeGreaterThan(0);
      }
    });
  }

  it("AI_ANALYSIS_STATUSES содержит оба значения, используемые бейджем анализа", () => {
    // Для анализа карта подписей живёт локально в StatusBadge, поэтому здесь
    // фиксируется набор значений, на который она опирается.
    expect(AI_ANALYSIS_STATUSES).toEqual(["SUCCESS", "FAILED"]);
  });
});
