# ADR-027: Phase 29 — Accounting Core and General Ledger

- **Status:** Accepted
- **Date:** 2026-12-15
- **Authority:** `docs/PHASES.md` (Phase 29), `docs/modules/23-MODULES-SPECIFICATION.md` (Section 15), `ADR-008`, `ADR-010`

## Context
Phase 29 establishes the authoritative Accounting Core and General Ledger (`gl_*`) prior to Accounts Receivable (Phase 30), Accounts Payable (Phase 31), Cash/Banking (Phase 32), Expenses, Budgeting, and Tax extensions. Financial posting requires strict double-entry integrity, open-period validation, currency conversion determinism, Maker-Checker Segregation of Duties (`SOD_JOURNAL_MAKER_CHECKER`), and immutable posted ledger evidence.

## Decisions
1. **Chart of Accounts & Posting Controls (`gl_accounts`):**
   - Accounts classify into `ASSET`, `LIABILITY`, `EQUITY`, `REVENUE`, and `EXPENSE`, with explicit `normal_balance` (`DEBIT` or `CREDIT`), optional parent hierarchy, `is_control_account`, and `allow_direct_posting`.
2. **Fiscal Period Lock Integrity (`gl_fiscal_periods`):**
   - Journal posting and reversals require a matching `OPEN` fiscal period covering `posting_date`. Posting into `SOFT_CLOSED` or `LOCKED` periods is rejected fail-closed (`422`). `LOCKED` periods cannot be reopened silently.
3. **Balanced Double-Entry & Functional Currency Precision (`NUMERIC(20, 4)` + `decimal.js`):**
   - Every journal entry validates `verifyDoubleEntryBalance()` (`SUM(debit) == SUM(credit)`) in both transaction currency and converted functional/base currency (`exchange_rate` rounded deterministically via `ROUND_HALF_UP`). Rounding residue on multi-line currency conversions is validated before posting so functional debits always equal functional credits.
4. **Immutable Posted Entries & Reversal-Only Corrections:**
   - Once posted (`POSTED`), `gl_journal_entries`, `gl_journal_lines`, and `gl_ledger_postings` are protected by PostgreSQL immutability triggers (`app.enforce_gl_ledger_immutability()` and `app.enforce_gl_posted_journal_immutability()`) and role privilege restrictions. Direct modification or deletion of posted financial entries fails at the database layer; corrections execute exclusively through approved opposing reversal journal entries (`status = REVERSED`, `reversed_by_entry_id`).
5. **Idempotent Posting & Maker-Checker SoD:**
   - Journal posting supports `Idempotency-Key` deduplication and enforces `SOD_JOURNAL_MAKER_CHECKER` (the journal creator cannot self-approve their own journal entry).
6. **Multi-Tenant Isolation:**
   - All 9 `gl_*` tables enforce `FORCE ROW LEVEL SECURITY` scoped by `organization_id = app.current_organization_id()`.
