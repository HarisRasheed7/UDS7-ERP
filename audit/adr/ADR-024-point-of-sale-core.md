# ADR-024: Point of Sale (POS) Core Architecture and Operational Controls

- **Status:** Accepted
- **Date:** 2026-12-12
- **Phase:** Phase 26 (Part III — Core Business Modules)
- **Authority:** `docs/PHASES.md` (Phase 26), `docs/modules/23-MODULES-SPECIFICATION.md` (Module 07 — POS Management), `docs/26-USER-ROLES-PERMISSIONS-SPECIFICATION.md`

---

## 1. Context & Problem Statement

UDS7 Enterprise requires a fast, reliable, keyboard/touch-friendly Point of Sale (POS) core supporting in-person retail checkout, shift cash drawer accountability, multi-tender split payments, hold/recall carts, controlled offline queueing with conflict-free sync, authorized voids and bounded refunds, without bypassing authoritative Phase 21 Inventory, Phase 22 Warehouse, or Phase 12 Master Data rules.

## 2. Architectural Decisions

### 2.1 Single Authoritative Inventory Ledger & Warehouse Execution
- POS checkouts (`SALE`), authorized `VOID` reversals, and `REFUND` restocks do **not** write duplicate stock ledger tables.
- Whenever a register maps to a physical `warehouse_id`, checkout invokes `warehouseService.pickAndIssueFromWarehouseInTx` (FEFO/FIFO picking & bin deduction) and restocks invoke `warehouseService.receiveIntoWarehouseInTx`. Location-only registers invoke `inventoryService.postIssueInTx` and `inventoryService.postReceiptInTx`.
- Posted sales receipts persist `inventory_tx_id` referencing `inventory_transactions(organization_id, id)`.

### 2.2 Register & Cashier Shift Accountability
- Registers (`pos_registers`) bind cleanly to `company_id`, `branch_id`, `location_id`, optional `warehouse_id`, and `currency_code`.
- Sales checkout requires an active `OPEN` cashier session (`pos_sessions`). Opening declares `opening_float`; drawer pay-ins/safe drops (`pos_cash_movements`) and `CASH` tender net of `change_due` update `expected_cash_amount`.
- Closing a shift records `counted_cash_amount` and exact `cash_variance_amount = counted_cash_amount - expected_cash_amount`, supporting manager reconciliation (`pos.session.reconcile`) with Segregation of Duties (`SOD_POS_SHIFT_RECONCILE`).

### 2.3 Idempotency & Controlled Offline Checkout Sync
- Every POS checkout accepts `Idempotency-Key` (`pos_idempotency_records`) and optional client-generated `offlineLocalId` (`pos_transactions.offline_local_id`), guaranteeing retries or offline reconnect replays never deduct stock or post duplicate financial handoffs twice.
- Browser POS stores offline receipts locally in deterministic JSON payloads and batch-syncs them via `POST /api/v1/pos/transactions/offline-sync`, capturing per-item `SYNCED`, `REPLAYED`, or `CONFLICT` outcomes cleanly.

### 2.4 Split Tenders, Customer Credit Exposure & Tokenized Card Boundaries
- `pos_payments` supports multiple payment rows per receipt (`CASH`, `CARD_TERMINAL`, `MOBILE_WALLET`, `GIFT_CARD`, `ON_ACCOUNT`, `BANK_TRANSFER`, `OTHER`).
- Raw PAN/CVV card data is strictly prohibited; card/wallet rows store only tokenized gateway references and optional `token_last4` (aligned with Phase 27 device contracts).
- `ON_ACCOUNT` tenders validate `customer_id`, `ACTIVE` status, and open credit exposure against `customers.credit_limit`.

### 2.5 Voids, Bounded Refunds & Append-Only Auditability
- Receipt voids (`pos.sale.void`) and refunds (`pos.sale.refund`) enforce server-side RBAC, bounded quantities (`returnQty <= quantity - refundedQty`), SoD policies (`SOD_POS_VOID_APPROVAL`, `SOD_POS_REFUND_APPROVAL`), inventory restocking, and compensating `pos_financial_handoffs` contracts ready for Phases 29/30/32.
- All POS lifecycle transitions append immutable rows to `pos_audit_events` protected by PostgreSQL `trg_pos_audit_events_immutable`.
