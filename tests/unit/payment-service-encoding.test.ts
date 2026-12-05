import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (relative: string) =>
  readFileSync(fileURLToPath(new URL(`../../${relative}`, import.meta.url)), "utf8");

/**
 * Mojibake signature: a Cyrillic `Р`/`С` immediately followed by a character
 * that only appears when UTF-8 bytes were read as cp1251 (Ђ-Џ, ђ-џ, ‚„…, ±, µ,
 * №, …). Normal Russian text never produces such pairs, so this pattern can be
 * asserted without matching the legitimate em-dash (U+2014) in prose.
 */
const MOJIBAKE_PAIR =
  /[РС][\u0080-\u00BF\u0402-\u040F\u0452-\u045F\u2018-\u201E\u2020-\u2022\u2030\u2039\u203A\u20AC\u2116\u2122\uFFFD]/;

/** Every non-ASCII character that appeared in the corrupted files. */
const MOJIBAKE_CHARS =
  /[\u201A\u201E\u0453\u2020\u2021\u2018\u2019\u201C\u201D\u2022\u0405\u0406\u0456\u0490\u0491\u2116\u00A0]/;

const occurrenceCount = (haystack: string, needle: string) =>
  haystack.split(needle).length - 1;

const PAYMENT_SERVICE = "services/payment.service.ts";

/**
 * The exact error messages restored after the encoding repair, with the number
 * of literals expected in the service. Counts (not line numbers) keep the test
 * stable across refactors while still pinning every repaired literal. The
 * `Не указан ID заказа` count is three because a fourth call site already held
 * the correct text before the repair.
 */
const RESTORED_MESSAGES: ReadonlyArray<readonly [string, number]> = [
  ["Недостаточно прав для фиксации платежа", 1],
  ["Недостаточно прав для оформления возврата", 1],
  ["Недостаточно прав для просмотра финансов", 1],
  ["Заказ не найден", 6],
  ["Валюта платежа должна совпадать с валютой заказа", 1],
  ["Сумма платежей превышает стоимость заказа", 1],
  ["Платёж с таким ключом уже существует", 1],
  ["Не указан ID заказа", 3],
  ["Платёж не найден", 5],
  ["Сумма возврата превышает сумму платежа", 1],
  ["Сумма возвратов превышает оплаченную сумму заказа", 1],
  ["Возврат с таким ключом уже существует", 1],
  ["Некорректные параметры запроса", 1],
];

describe("payment service encoding", () => {
  const service = read(PAYMENT_SERVICE);

  it("contains no UTF-8-as-cp1251 mojibake in the payment service", () => {
    expect(service).not.toMatch(MOJIBAKE_PAIR);
    expect(service).not.toMatch(MOJIBAKE_CHARS);
  });

  it("keeps every restored error message exactly once where expected", () => {
    for (const [message, count] of RESTORED_MESSAGES) {
      const literal = `"${message}"`;
      expect(occurrenceCount(service, literal), message).toBe(count);
    }

    const total = RESTORED_MESSAGES.reduce((sum, [, count]) => sum + count, 0);
    expect(total).toBe(24);
  });

  it.each([
    PAYMENT_SERVICE,
    "tests/unit/payment-service.test.ts",
    "tests/http-live/security.spec.ts",
  ])("rejects the mojibake character set in %s", (relative) => {
    const content = read(relative);
    expect(content).not.toMatch(MOJIBAKE_PAIR);
    expect(content).not.toMatch(MOJIBAKE_CHARS);
  });
});
