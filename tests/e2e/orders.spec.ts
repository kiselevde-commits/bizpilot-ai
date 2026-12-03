import { expect, test } from "@playwright/test";
import { login } from "./helpers/auth";

/**
 * Commercial orders — access control only.
 *
 * The full «КП → заказ» conversion is covered by unit and guarded PostgreSQL
 * integration tests. This E2E scenario is intentionally read-only so it can run
 * against a seeded demo workspace without creating commercial data.
 */
test.describe("Commercial orders — доступ по ролям", () => {
  test("OPERATOR получает отказ вместо списка заказов", async ({ page }) => {
    await login(page, "OPERATOR");

    await page.goto("/orders");

    await expect(page.getByRole("heading", { level: 1, name: "Заказы" })).toBeVisible();
    await expect(page.getByText("Недостаточно прав")).toBeVisible();
    await expect(page.getByText("Список заказов")).toHaveCount(0);
  });

  test("ADMIN открывает список заказов", async ({ page }) => {
    await login(page, "ADMIN");

    await page.goto("/orders");

    await expect(page.getByRole("heading", { level: 1, name: "Заказы" })).toBeVisible();
    await expect(page.getByText("Недостаточно прав")).toHaveCount(0);
    await expect(page.getByText("Список заказов")).toBeVisible();
  });
});
