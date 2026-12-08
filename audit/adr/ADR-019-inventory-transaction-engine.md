# ADR-019: Atomic Ledger-Oriented Inventory Transaction Engine & Reconciliation Governance

* **Status:** Approved by Specification (`docs/PHASES.md` Phase 21, `docs/13-DATA-MODEL.md` Sec 34–41, `docs/14-API-SPECIFICATION.md` Sec 85 & 2500–2730, `docs/26-USER-ROLES-PERMISSIONS-SPECIFICATION.md` Sec 34, 439–442 & 510–581)
* **Date:** December 2026
* **Phase:** Phase 21 — Inventory Transaction Engine (Part III Core Business Modules)

## Context
Part III enters core operational ERP modules starting with the **Inventory Transaction Engine**. Inventory quantities represent physical and financial assets that must remain accurate under concurrent warehouse operations, partial fulfillments, unit-of-measure conversions, backdating constraints, closed fiscal/inventory periods, and error corrections.

## Options Considered
* **Option A: PostgreSQL-Authoritative Append-Only Stock Ledger + Lock-Ordered Stock Balance Projection + Database Trigger Enforcement (`server/src/modules/inventory/`):**
  Every stock mutation executes inside `withTenantTransaction` (`FORCE ROW LEVEL SECURITY` as `erp_app_runtime`) with deterministic lock-ordered `SELECT ... FOR UPDATE`, atomic idempotency deduplication, UoM conversion to base quantity (`NUMERIC(20, 4)`), explicit policy & period-lock checks, database-trigger immutability on `inventory_stock_movements`, trigger-guarded writes on `inventory_stock_balances`, explicit reservation lifecycle (`ACTIVE` / `PARTIALLY_FULFILLED` / `FULFILLED` / `RELEASED`), explicit SoD-governed adjustments, and non-destructive contra reversals + reconciliation tooling.
* **Option B: Direct CRUD quantity editing on product/stock balance rows.** Rejected by `docs/PHASES.md` Phase 21 ("Do not allow arbitrary balance edits to replace the transaction history") and `docs/13-DATA-MODEL.md` Sec 34 ("The system must not treat stock quantity as a freely editable field") because direct balance mutations erase audit lineage, lose concurrent increments/decrements, and break financial/reconciliation traceability.

## Decision
**Adopt Option A:**
1. **Strict Non-Editable Stock Ledger & Guarded Balances:**
   * `inventory_stock_movements` records every signed stock delta (`+` / `-`) with `balance_before`, `balance_after`, `entered_quantity`, `conversion_factor`, `base_uom_id`, `unit_cost`, and `total_cost_delta`. PostgreSQL trigger `trg_inventory_movements_immutable` rejects `DELETE` unconditionally and blocks `UPDATE` on every immutable ledger column (permitting only `is_reversed` `FALSE -> TRUE`).
   * `inventory_stock_balances` maintains concurrency-locked `on_hand_qty`, `reserved_qty`, generated `available_qty = on_hand_qty - reserved_qty`, and weighted-average `valuation_cost`. PostgreSQL trigger `trg_inventory_balances_guard` forbids arbitrary edits or deletes unless the engine sets transaction-local `app.inventory_engine_write = 'allowed'`.
2. **All Core Transaction Types (`RECEIPT`, `ISSUE`, `TRANSFER`, `RESERVATION`, `ADJUSTMENT`, `REVERSAL`):**
   * `RECEIPT`: increases stock on hand and recalculates weighted-average valuation cost cleanly (`Decimal` 38-digit math).
   * `ISSUE`: verifies available quantity (`on_hand_qty - reserved_qty`) unless consuming a linked `reservationId` or explicitly permitted by scoped `allow_negative_stock` policy.
   * `TRANSFER`: executes atomic twin-leg `TRANSFER_OUT` + `TRANSFER_IN` within one PostgreSQL transaction, sorting balance keys deterministically before locking to prevent deadlocks under bidirectional concurrent transfers.
   * `RESERVATION`: creates `inventory_stock_reservations` commitments raising `reserved_qty` without distorting physical `on_hand_qty`; supports `RELEASE` and `FULFILL` (atomically deducting `reserved_qty` and issuing physical stock).
   * `ADJUSTMENT`: creates governed stock count/variance corrections; respects `require_adjustment_approval` and existing Separation of Duties (`SOD_INVENTORY_ADJUST_APPROVAL`: creator cannot self-approve).
   * `REVERSAL`: creates an offsetting `REVERSAL` contra-transaction and contra-movements linked to the original `POSTED` transaction (`409 Conflict` if already reversed, and validates resulting available stock so reversals cannot silently breach negative-stock/reservation invariants).
3. **Explicit Policies, Period Locks, UoM Conversions, & Idempotency:**
   * Resolves scoped rules cleanly (`LOCATION -> BRANCH -> COMPANY -> ORGANIZATION -> configuration defaults`), checks active `inventory_period_locks` and Phase 08 `fiscal_years` (`CLOSED` / `LOCKED`), rejects future/stale backdated postings outside `max_backdate_days`, converts entered UoMs via direct or inverse `uom_conversions` cleanly, and deduplicates client retries via `inventory_idempotency_records`.
4. **Reconciliation & Phase 19 Worker Support:**
   * Provides on-demand and background-job (`inventory.reconcile`) reconciliation comparing `inventory_stock_balances` against summed `inventory_stock_movements` deltas and active reservations, persisting immutable snapshots in `inventory_reconciliation_runs`.

## Consequences
* Physical and available stock stay consistent even under parallel concurrent requests, failed partial lines, and network retries.
* Arbitrary balance tampering or silent history rewriting is blocked at both API and PostgreSQL trigger layers.
* Downstream Phase 22 (Warehouse Zones/Bins), Phase 23–25 (Purchasing/Sales/POS), and Accounting GL costing consume a single authoritative stock engine.
