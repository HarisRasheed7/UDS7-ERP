# ADR-028: Phase 30 — Accounts Receivable and Customer Collections

- **Status:** Accepted
- **Date:** 2026-12-16
- **Authority:** `docs/PHASES.md` (Phase 30), `docs/modules/23-MODULES-SPECIFICATION.md` (Module 12 — Accounts Receivable), `docs/features/25-FEATURE-SPECIFICATION.md` (Section 29), `ADR-027`

## Context

Phase 30 establishes the authoritative Accounts Receivable (AR) subledger and Customer Collections engine on top of Phase 13 Master Data (`customers`, `payment_terms`), Phase 25 Sales Order & Fulfillment (`sales_invoicing_handoffs`), and Phase 29 Accounting Core & General Ledger (`gl_accounts`, `gl_fiscal_periods`, `gl_journal_entries`, `gl_ledger_postings`). Enterprise receivables require strict single-source customer balance tracking, idempotent receipt posting, deterministic partial payment allocation, Segregation of Duties on credit notes and bad-debt write-offs, dispute & dunning tracking, and provable reconciliation between AR subledger totals and the GL AR control account.

## Decisions

1. **AR Control Configuration (`ar_control_settings`):**
   - Each organization configures authoritative GL accounts (`receivables_control_account_id`, `revenue_account_id`, `tax_payable_account_id`, `cash_clearing_account_id`, `credit_memo_account_id`, `writeoff_expense_account_id`), credit-limit enforcement mode, and aging bucket thresholds (`[30, 60, 90]`).
   - Automated subledger postings (`AUTOMATED_HANDOFF`) are permitted to post to active GL control accounts (`is_control_account = true`), while manual GL journals remain blocked from direct posting when `allow_direct_posting = false`.
2. **Customer Invoices & Sales Handoff Integration (`ar_invoices`, `ar_invoice_lines`):**
   - Invoices may be created directly or converted atomically from Phase 25 `sales_invoicing_handoffs` (`READY_TO_INVOICE` → `POSTED_TO_AR`) inside a single database transaction.
   - Posting an invoice validates customer credit exposure (when `enforce_credit_limit = true`), locks the customer/invoice state, posts a balanced GL journal (`DR AR Control`, `CR Revenue`, `CR Tax Payable`), and enforces immutability on financial amounts once `status <> 'DRAFT'`.
3. **Idempotent Receipts & Partial Payment Allocation (`ar_receipts`, `ar_payment_allocations`):**
   - Receipt creation and posting deduplicate cleanly via `Idempotency-Key` (`ar_receipts.idempotency_key` and `ar_idempotency_records`), ensuring network retries never duplicate cash/bank GL postings or double-reduce receivables.
   - Receipts post `DR Cash/Bank Clearing`, `CR AR Control` and support one-to-many partial or full allocations across open invoices of the same customer and currency (`SELECT ... FOR UPDATE` row locking in deterministic invoice order).
   - Invoice `paid_amount`, `credited_amount`, `written_off_amount`, and `balance_due` satisfy `balance_due = total_amount - paid_amount - credited_amount - written_off_amount >= 0` enforced by PostgreSQL `CHECK` constraints and domain invariants.
4. **Credit Notes, Bad-Debt Write-Offs & Maker-Checker SoD (`ar_credit_notes`):**
   - Credit notes and bad-debt write-offs follow `DRAFT → PENDING_APPROVAL → APPROVED → POSTED / APPLIED` with `SOD_AR_CREDIT_WRITEOFF_MAKER_CHECKER` blocking self-approval by the creator (`created_by !== approved_by`).
   - Reversing posted receipts, invoices (via void/reversal when unallocated), or credit notes executes opposing Phase 29 GL journal reversals atomically in the same transaction.
5. **Collections, Disputes, Statements & Subledger-to-GL Reconciliation:**
   - Disputes (`ar_collection_disputes`) and dunning reminders (`ar_collection_reminders`) track overdue follow-ups and optionally place invoices into `DISPUTED` status without corrupting financial balances.
   - Subledger-to-GL reconciliation compares open AR invoice balances and unapplied credits/receipts against the posted GL AR control account (`gl_ledger_postings`) and flags any non-zero variance or unposted reference.
6. **Multi-Tenant Defense-in-Depth & Append-Only Audit:**
   - All 11 `ar_*` tables enforce `FORCE ROW LEVEL SECURITY` scoped by `organization_id = app.current_organization_id()` and `NUMERIC(20, 4)` decimal precision (`decimal.js`), paired with an immutable append-only `ar_audit_events` log.
