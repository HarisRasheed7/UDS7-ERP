# ADR-030: Phase 32 — Cash, Banking, and Payment Instruments

- **Status:** Accepted
- **Date:** 2026-12-18
- **Authority:** `docs/PHASES.md` (Phase 32), `docs/modules/23-MODULES-SPECIFICATION.md` (Module 14 — Cash & Banking), `docs/features/25-FEATURE-SPECIFICATION.md` (Sections 31–32), `ADR-027`, `ADR-028`, `ADR-029`

## Context

Phase 32 establishes the authoritative **Cash, Banking, and Payment Instruments (`bank_*`, `payment_instruments`, `payment_provider_events`)** subledger integrated with Phase 29 Accounting Core & General Ledger (`gl_*`), Phase 30 Accounts Receivable (`ar_receipts`), and Phase 31 Accounts Payable (`ap_payments`). Enterprise treasury requires atomic tracking of cash boxes and bank accounts, check/transfer payment instruments, idempotent external payment provider ingestion separated from internal GL posting, maker-checker internal transfers, bank statement reconciliation with explicit difference handling, and provable cash-to-GL reconciliation.

## Decisions

1. **Cash & Bank Account Master (`bank_accounts`):**
   - Each cash box, petty cash fund, checking/savings account, or merchant clearing account binds to a tenant-scoped GL Asset account (`gl_accounts`), currency, and optional company/branch scope, maintaining deterministic `book_balance` and `reconciled_balance` in `NUMERIC(20, 4)`.
   - Raw sensitive bank account numbers and IBANs are never stored or returned verbatim in treasury queries; normalized masked forms (`account_number_masked`, `routing_or_iban_masked`) are persisted.
2. **Payment Instruments & References (`payment_instruments`):**
   - Tracks checks issued/received, wire/ACH references, card batches, and provider payment tokens (`ISSUED`, `PRESENTED`, `CLEARED`, `BOUNCED`, `CANCELLED`, `EXPIRED`) with unique active reference guards per bank account.
3. **Immutable Cash/Bank Ledger, Internal Transfers & Maker-Checker SoD (`bank_transactions`, `bank_transfers`):**
   - Posted transactions and transfers are protected by `Idempotency-Key` deduplication and PostgreSQL trigger `app.enforce_bank_tx_immutability()` preventing modification or deletion of posted monetary amounts, accounts, dates, or directions.
   - Maker-Checker Segregation of Duties (`SOD_BANKING_TX_MAKER_CHECKER`, `SOD_BANKING_TRANSFER_MAKER_CHECKER`) prohibits creators from self-posting their own bank transactions or self-approving internal cash/bank transfers.
   - Reversals mark original entries `REVERSED`, reverse associated GL journals (`accountingService.reverseJournalInTx`), restore `book_balance`, and unblock reconciled flags only through formal reconciliation reversals.
4. **External Payment Provider Boundary & Recoverable AR/AP Linking (`payment_provider_events`):**
   - External payment provider webhooks (`STRIPE`, `PAYPAL`, `ADYEN`, `BANK_FEED`, `LOCAL_GATEWAY`, `SIMULATED`) ingest into `payment_provider_events` keyed uniquely by `(organization_id, provider_code, external_event_id)` before touching internal ledgers.
   - Duplicate external events return deterministic replay state (`DUPLICATE_IGNORED` / `replayed: true`) with zero duplicate bank transactions, zero duplicate GL entries, and zero duplicate AR/AP allocations.
   - Failed downstream linking transitions cleanly to `FAILED_RECOVERABLE` and supports idempotent retry/recovery (`POST /api/v1/banking/provider-events/:id/recover`).
5. **Bank Statement Import, Difference Analysis & Reconciliation (`bank_statements`, `bank_statement_lines`, `bank_reconciliations`):**
   - Supports importing bank statements, auto/manual line matching against posted `bank_transactions`, creating missing fee/interest adjustment transactions directly from unmatched bank lines, computing reconciliation differences (`statementClosingBalance` vs. `bookBalanceSnapshot` adjusted for unreconciled deposits/withdrawals), locking matched lines upon `COMPLETED`, and reversing completed reconciliations cleanly.
6. **Multi-Tenant `FORCE ROW LEVEL SECURITY` & Append-Only Audit:**
   - All 11 Phase 32 tables enforce `FORCE ROW LEVEL SECURITY` scoped by `organization_id = app.current_organization_id()` and `NUMERIC(20, 4)` arithmetic (`decimal.js`), paired with immutable `bank_audit_events`.
