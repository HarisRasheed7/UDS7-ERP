'use strict';

const { test, expect } = require('@playwright/test');

test.describe('UDS7 Enterprise Browser E2E Smoke Suite', () => {
  test('logs into seeded demo tenant and navigates Accounting, Receivables, Payables, and Banking workspaces cleanly', async ({
    page
  }) => {
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    const serverErrors = [];
    page.on('response', (res) => {
      if (res.status() >= 500) {
        serverErrors.push(`${res.status()} ${res.url()}`);
      }
    });

    await page.goto('/login');
    await expect(page.getByRole('heading', { name: 'Sign In' })).toBeVisible();

    await page.fill('#login-email', 'owner@uds7demo.local');
    await page.fill('#login-password', 'Uds7Admin#2026!');
    await page.getByRole('button', { name: 'Sign In' }).click();

    await page.waitForURL('http://127.0.0.1:3000/');
    await expect(page.locator('body')).toContainText('UDS7 Demo Corp', { timeout: 15000 });

    await page.goto('/banking');
    await expect(
      page.getByRole('heading', { name: 'Cash, Banking & Payment Instruments' })
    ).toBeVisible();
    await expect(page.locator('body')).toContainText('BANK-MAIN', { timeout: 15000 });
    await expect(page.locator('body')).toContainText('Rs 25,000.00');

    await page.getByRole('tab', { name: /Transactions & Transfers/i }).click();
    await expect(page.locator('body')).toContainText('Prepare Deposit / Withdrawal / Adjustment');

    await page.getByRole('tab', { name: /Reconciliation & Providers/i }).click();
    await expect(page.locator('body')).toContainText('Cash Position vs General Ledger Control');

    await page.goto('/payables');
    await expect(page.getByRole('heading', { name: /Accounts Payable/i })).toBeVisible({
      timeout: 15000
    });

    await page.goto('/receivables');
    await expect(page.getByRole('heading', { name: /Accounts Receivable/i })).toBeVisible({
      timeout: 15000
    });

    await page.goto('/accounting');
    await expect(page.getByRole('heading', { name: /Accounting/i })).toBeVisible({
      timeout: 15000
    });

    expect(pageErrors).toEqual([]);
    expect(serverErrors).toEqual([]);
  });
});
