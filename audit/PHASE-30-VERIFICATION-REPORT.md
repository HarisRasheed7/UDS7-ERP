# Phase 30 Verification Report — Accounts Receivable and Customer Collections

**Date:** 2026-12-16  
**Status:** VERIFIED (All Phase 30 Deliverables & Full Verification Gates Executed on `main`)  
**Primary ADR:** [ADR-028-accounts-receivable-and-collections.md](./adr/ADR-028-accounts-receivable-and-collections.md)  
**Phase Gate Script:** [test_phase_30.js](./verification/test_phase_30.js)

---

## 1. Executive Summary

Phase 30 establishes the authoritative **Accounts Receivable (AR) Subledger and Customer Collections (`ar_*`)** integrated with Phase 13 Master Data (`customers`, `payment_terms`), Phase 25 Sales Order & Fulfillment (`sales_invoicing_handoffs`), and Phase 29 Accounting Core & General Ledger (`gl_*`):

- **AR Control Configuration & Protected GL Control Accounts (`ar_control_settings`):** Configures Receivables Control, Revenue, Tax Payable, Cash/Bank Clearing, Credit Memo, and Bad-Debt Write-Off GL accounts along with credit-limit enforcement and aging thresholds. Automated subledger postings (`AUTOMATED_HANDOFF`) post cleanly to `is_control_account = true` accounts even when manual direct GL posting is disabled.
- **Customer Invoices & Sales Handoff Conversion (`ar_invoices`, `ar_invoice_lines`):** Supports direct invoicing and atomic Phase 25 `sales_invoicing_handoffs` conversion (`POST /api/v1/ar/invoices/from-handoff`), enforcing credit-limit checks, due-date resolution, immutable posted invoice principal amounts (PostgreSQL trigger `enforce_ar_posted_invoice_immutability`), and atomic GL journal posting/void reversal.
- **Idempotent Customer Receipts & Partial Payment Allocations (`ar_receipts`, `ar_payment_allocations`):** Enforces `Idempotency-Key` deduplication (`ar_receipts.idempotency_key` and `ar_idempotency_records`) so network retries never duplicate cash/bank GL postings or reduce receivables twice. Supports partial and multi-invoice payment allocations with deterministic `SELECT ... FOR UPDATE` row locking and full receipt reversal restoring open invoice balances and reversing GL entries.
- **Credit Notes, Bad-Debt Write-Offs & Maker-Checker SoD (`ar_credit_notes`):** Enforces `SOD_AR_CREDIT_WRITEOFF_MAKER_CHECKER` (`finance.ar.credit_manage` vs `finance.ar.credit_approve`), preventing creators from self-approving credit adjustments or write-offs.
- **Disputes, Dunning Reminders, Aging, Statements & GL Reconciliation (`ar_collection_disputes`, `ar_collection_reminders`):** Tracks disputed invoices (`DISPUTED` status lifecycle), logs dunning reminders with balance snapshots, computes customer aging buckets (`Current`, `1-30`, `31-60`, `61-90`, `90+`) and chronological customer statements, and proves zero-variance (`0.0000`) reconciliation between AR subledger net receivables and the GL AR Control account.

---

## 2. Implemented Scope & Key Artifacts

- **ADR & Migration:** [ADR-028](./adr/ADR-028-accounts-receivable-and-collections.md), [0024_init_accounts_receivable.sql](../database/migrations/0024_init_accounts_receivable.sql), [0024_init_accounts_receivable.down.sql](../database/migrations/0024_init_accounts_receivable.down.sql) (`8` `finance.ar.*` permissions, `SOD_AR_CREDIT_WRITEOFF_MAKER_CHECKER`, and `11` `FORCE ROW LEVEL SECURITY` tables).
- **Shared Contracts:** [permissions.js](../shared/constants/permissions.js), [arInvoiceSchemas.js](../shared/contracts/arInvoiceSchemas.js), [arReceiptCreditSchemas.js](../shared/contracts/arReceiptCreditSchemas.js), [arCollectionsSchemas.js](../shared/contracts/arCollectionsSchemas.js), [shared/index.js](../shared/index.js).
- **Cross-Module Integration Helpers:** [accounting/application/journalLedger.service.js](../server/src/modules/accounting/application/journalLedger.service.js), [accounting/domain/coaAndPeriodEngine.js](../server/src/modules/accounting/domain/coaAndPeriodEngine.js), [sales/application/sales.service.js](../server/src/modules/sales/application/sales.service.js).
- **Backend (`server/src/modules/ar/`):** Domain (`arInvoiceEngine.js`, `arReceiptAllocationEngine.js`, `arCreditWriteOffEngine.js`, `arAgingAndReconciliationEngine.js`), Repositories (`arCommon.repository.js`, `arInvoice.repository.js`, `arReceipt.repository.js`, `arCollections.repository.js`), Services (`arSupport.js`, `arInvoice.service.js`, `arReceipt.service.js`, `arCollections.service.js`, `ar.service.js`), API Routes (`arRouteHelpers.js`, `arInvoice.routes.js`, `arReceipt.routes.js`, `arCollections.routes.js`, `ar.routes.js`), mounted in [app.js](../server/src/app.js), documented in [openapi.js](../server/src/api/documentation/openapi.js), and registered in [projection.js](../server/src/modules/search/domain/projection.js).
- **Frontend (`/receivables`):** [arService.js](../client/src/services/arService.js), [routes.config.js](../client/src/config/routes.config.js), [navigation.config.js](../client/src/config/navigation.config.js), [breadcrumbs.js](../client/src/navigation/breadcrumbs.js), [receivables.module.css](../client/src/app/receivables/receivables.module.css), [InvoicesCreditsTab.jsx](../client/src/app/receivables/InvoicesCreditsTab.jsx), [ReceiptsAllocationsTab.jsx](../client/src/app/receivables/ReceiptsAllocationsTab.jsx), [CollectionsAgingTab.jsx](../client/src/app/receivables/CollectionsAgingTab.jsx), [receivables/page.jsx](../client/src/app/receivables/page.jsx).
- **Verification Suites:** [arCollectionsEngine.test.js](../tests/unit/server/arCollectionsEngine.test.js) (`3/3`), [accountsReceivableCollections.test.js](../tests/integration/ar/accountsReceivableCollections.test.js) (`1/1`), [test_phase_30.js](./verification/test_phase_30.js) (`33/33`), and `npm run verify:full` (`56/56` Vitest files / `152/152` tests, `31/31` phase gate suites, `35/35` Next.js build routes).
