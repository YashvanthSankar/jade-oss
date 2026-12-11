import { expect, test } from "@playwright/test";

/** The contact address the server was built with (apps/web/lib/legal.ts): the placeholder unless JADE_LEGAL_EMAIL is set. */
const EMAIL = process.env.JADE_LEGAL_EMAIL || "legal@example.com";

// Task 31: the legal pages Razorpay's review needs. Each is public, has its h1, and the footer links to them.
const PAGES = [
  { path: "/terms", h1: "Terms of service" },
  { path: "/privacy", h1: "Privacy policy" },
  { path: "/refunds", h1: "Cancellation and refund policy" },
  { path: "/contact", h1: "Contact us" },
  { path: "/shipping", h1: "Delivery policy" },
] as const;

for (const pg of PAGES) {
  test(`${pg.path} renders with its heading, date and the legal footer`, async ({ page }) => {
    const res = await page.goto(pg.path);
    expect(res?.status()).toBe(200);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(pg.h1);
    await expect(page.getByText("Last updated 10 December 2026")).toBeVisible();
    await expect(page.locator("html")).not.toHaveAttribute("data-theme", "dark");
    const legal = page.getByRole("navigation", { name: "Legal" });
    for (const l of ["Terms", "Privacy", "Refunds", "Contact"]) await expect(legal.getByRole("link", { name: l, exact: true })).toBeVisible();
    expect(await page.content()).not.toContain("TODO_");
  });
}

test("the contact page shows the email and reply time", async ({ page }) => {
  await page.goto("/contact");
  await expect(page.getByRole("link", { name: EMAIL })).toHaveAttribute("href", `mailto:${EMAIL}`);
  await expect(page.getByText("We reply within 2 working days.")).toBeVisible();
});

test("the home page does not show the email", async ({ page }) => {
  const res = await page.goto("/");
  expect(await res!.text()).not.toContain(EMAIL);
});
