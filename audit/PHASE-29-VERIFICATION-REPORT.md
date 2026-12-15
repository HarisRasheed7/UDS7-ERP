# Phase 29 Verification Report — Accounting Core and General Ledger

**Date:** 2026-12-15  
**Status:** VERIFIED (All Phase 29 Deliverables & Full Verification Gates Executed on `main`)  
**Primary ADR:** [ADR-027-accounting-core-and-general-ledger.md](./adr/ADR-027-accounting-core-and-general-ledger.md)  
**Phase Gate Script:** [test_phase_29.js](./verification/test_phase_29.js)

---

## 1. Executive Summary

Phase 29 establishes the authoritative **Accounting Core and General Ledger (`gl_*`)**:
- **Chart of Accounts & Posting Controls (`gl_accounts`):** Categorizes accounts (`ASSET`, `LIABILITY`, `EQUITY`, `REVENUE`, `EXPENSE`) with `DEBIT`/`CREDIT` normal balances, parent hierarchy, control flags, and `allow_direct_posting` enforcement blocking direct postings to header accounts.
- **Fiscal Periods & Multi-Currency FX (`gl_fiscal_periods`, `gl_exchange_rates`):** Manages `OPEN`, `SOFT_CLOSED`, and permanent `LOCKED` period states (`LOCKED` cannot reopen) and deterministic `NUMERIC(20, 8)` FX conversions into `NUMERIC(20, 4)` functional ledger currency (`decimal.js` `ROUND_HALF_UP`).
- **Balanced Double-Entry Journals, Maker-Checker SoD & Idempotency:** Validates `SUM(debit) == SUM(credit)` in both transaction and functional currencies (`verifyDoubleEntryBalance`), enforces `Idempotency-Key` deduplication, and enforces `SOD_JOURNAL_MAKER_CHECKER` (creators cannot approve their own journal).
- **Immutable Posted Ledger & Controlled Reversals:** Once posted (`POSTED`), `gl_journal_entries`, `gl_journal_lines`, `gl_ledger_postings`, and `gl_audit_events` are blocked from direct modification/deletion by PostgreSQL triggers (`enforce_gl_posted_journal_immutability`, `enforce_gl_posted_line_immutability`, `enforce_gl_ledger_immutability`, `enforce_gl_event_immutability`). Corrections execute exclusively via opposing `REVERSAL` entries in open periods.
- **Automated Posting Rules & Trial Balance:** Supports template posting rules (`gl_posting_rules` + `POST /accounting/posting-rules/execute`) and deterministic Trial Balance reporting (`GET /accounting/trial-balance`) aggregated directly from posted General Ledger entries.

---

## 2. Implemented Scope & Key Artifacts

- **ADR & Migration:** [ADR-027](./adr/ADR-027-accounting-core-and-general-ledger.md), [0023_init_accounting_gl.sql](../database/migrations/0023_init_accounting_gl.sql), [0023_init_accounting_gl.down.sql](../database/migrations/0023_init_accounting_gl.down.sql) (`4` new permissions + `9` `FORCE ROW LEVEL SECURITY` tables).
- **Shared Contracts:** [permissions.js](../shared/constants/permissions.js), [accountingCoaPeriodSchemas.js](../shared/contracts/accountingCoaPeriodSchemas.js), [accountingJournalSchemas.js](../shared/contracts/accountingJournalSchemas.js), [shared/index.js](../shared/index.js).
- **Backend (`server/src/modules/accounting/`):** Domain (`coaAndPeriodEngine.js`, `currencyAndPostingRuleEngine.js`, `doubleEntryJournalEngine.js`, `ledgerTrialBalanceEngine.js`), Repositories (`glCommon.repository.js`, `coaPeriodRate.repository.js`, `journalLedger.repository.js`), Services (`accountingSupport.js`, `coaPeriod.service.js`, `journalLedger.service.js`, `accounting.service.js`), API Routes (`coaPeriod.routes.js`, `journalLedger.routes.js`, `accounting.routes.js`), mounted in [app.js](../server/src/app.js), documented in [openapi.js](../server/src/api/documentation/openapi.js), and registered in [projection.js](../server/src/modules/search/domain/projection.js).
- **Frontend (`/accounting`):** [accountingService.js](../client/src/services/accountingService.js), [routes.config.js](../client/src/config/routes.config.js), [navigation.config.js](../client/src/config/navigation.config.js), [breadcrumbs.js](../client/src/navigation/breadcrumbs.js), [accounting.module.css](../client/src/app/accounting/accounting.module.css), [CoaPeriodsTab.jsx](../client/src/app/accounting/CoaPeriodsTab.jsx), [JournalsLedgerTab.jsx](../client/src/app/accounting/JournalsLedgerTab.jsx), [accounting/page.jsx](../client/src/app/accounting/page.jsx).
- **Verification Suites:** [accountingGlEngine.test.js](../tests/unit/server/accountingGlEngine.test.js), [accountingGlCore.test.js](../tests/integration/accounting/accountingGlCore.test.js), [test_phase_29.js](./verification/test_phase_29.js) (`29/29` checks).
