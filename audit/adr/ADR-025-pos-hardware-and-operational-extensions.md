# ADR-025: Phase 27 — POS Hardware and Operational Extensions

- **Status:** Accepted
- **Date:** 2026-12-13
- **Authority:** `docs/PHASES.md` (Phase 27), `docs/modules/23-MODULES-SPECIFICATION.md` (Section 11), `docs/26-USER-ROLES-PERMISSIONS-SPECIFICATION.md`, `ADR-024`

## Context
Phase 26 established Point of Sale (POS) Core (`pos_registers`, `pos_sessions`, `pos_cash_movements`, `pos_carts`, `pos_transactions`, `pos_payments`, `pos_financial_handoffs`, `pos_audit_events`, and `pos_idempotency_records`). Phase 27 extends store counter operations to support peripheral configurations, simulated/contract-verified hardware integrations, failure fallback handling, diagnostic logs, and multi-register store-wide end-of-day (EOD) reconciliation.

## Decisions
1. **Strict Device & Simulator Contract Transparency:**
   - Every peripheral (`RECEIPT_PRINTER`, `BARCODE_SCANNER`, `CASH_DRAWER`, `PAYMENT_TERMINAL`, `CUSTOMER_DISPLAY`, `WEIGHT_SCALE`) stores its protocol (`ESC_POS_NETWORK`, `ESC_POS_USB`, `BROWSER_PRINT`, `HID_WEDGE`, `SERIAL_SCALE`, `SIMULATED_TERMINAL`, `REST_TERMINAL_BRIDGE`) and explicit `simulator_mode` (`HEALTHY`, `OFFLINE`, `PAPER_OUT`, `JAMMED`, `TIMEOUT`, `DECLINED`).
   - Hardware actions are verified against explicit simulator contracts and never falsely report `PRINTED`, `OPENED`, or `APPROVED` when a device is offline, out of paper, jammed, timed out, or declined.
2. **Resilient Fallback & Print Spooler:**
   - Failed printer dispatches track `retry_count` vs `max_retries` and transition cleanly to `FALLBACK_BROWSER` (80mm/58mm printable HTML) or `FALLBACK_EMAIL` (receipt email handoff) without ever dropping the completed sale.
   - All cash drawer kicks (`CASH_SALE`, `CASH_REFUND`, `NO_SALE`, `PAY_IN`, `SAFE_DROP`, `DIAGNOSTIC_TEST`) are logged; `NO_SALE` requires a non-empty audit reason and appropriate permission.
3. **Immutable Hardware Diagnostics & Multi-Register Store EOD:**
   - `pos_hardware_diagnostic_logs` is append-only and enforced via `BEFORE UPDATE OR DELETE` PostgreSQL trigger (`app.enforce_pos_hw_diag_immutability()`).
   - `pos_store_day_closes` consolidates shift totals across all registers for a store/warehouse/branch on a business date and blocks EOD submission while open shifts remain unless explicitly resolved.
   - Store EOD reconciliation enforces Segregation of Duties (`SOD_POS_STORE_EOD_RECONCILE`): the user who submits the store EOD cannot reconcile/approve their own EOD report.
4. **Defense-in-Depth Multi-Tenancy:**
   - All 7 new tables enforce `FORCE ROW LEVEL SECURITY` scoped by `organization_id = app.current_organization_id()`.

## Consequences
- Every peripheral category has persisted configuration, diagnostic logging, tested success + failure/fallback transitions, and UI controls under `/pos`.
- Migration `0021` cleanly pairs `.sql` and `.down.sql` with canonical `pos.*` permissions and system role backfills.
