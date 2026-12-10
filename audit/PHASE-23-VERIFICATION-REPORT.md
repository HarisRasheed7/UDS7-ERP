# Phase 23 Verification Report — Purchasing and Procurement

**Date:** 2026-12-10  
**Status:** VERIFIED (All Phase 23 Deliverables & CI Gates Passed on Branch `feat/phase-23-purchasing-and-procurement`)  
**Primary ADR:** [ADR-021-purchasing-and-procurement.md](./adr/ADR-021-purchasing-and-procurement.md)  
**Phase Gate Script:** [test_phase_23.js](./verification/test_phase_23.js)

---

## 1. Executive Summary

Phase 23 delivers traceable **Purchasing and Procurement** from requisition through receipt, discrepancy tracking, returns, and AP handoff contracts:
- Purchase Requisitions (`PR`) with SoD maker-checker approvals and partial/full conversion to Purchase Orders (`CONVERTED`).
- Purchase Orders (`PO`) snapshotting supplier commercial terms (`payment_term_id`, net/discount days, currency, exchange rate, lead-time expected delivery), enforcing maker-checker SoD (`SOD_PO_MAKER_CHECKER`), and automatically resetting approval + releasing commitments when an approved PO is edited prior to receipt.
- Goods Receipts (`GRN`) executing inside a single authoritative PostgreSQL transaction through Phase 22/21 stock primitives (`warehouseService.receiveIntoWarehouseInTx` / `inventoryService.postReceiptInTx`), recording line discrepancies (`SHORT_DELIVERY`, `OVER_DELIVERY`, `DAMAGED`, `QUALITY_HOLD`, `WRONG_ITEM`), isolating rejected units from good inventory, enforcing configurable over-delivery tolerances, and deduplicating retries cleanly via `purchase_idempotency_records`.
- Purchase Returns (`PRT`) bounded by accepted minus returned quantities, governed by `SOD_PURCHASE_RETURN_APPROVAL`, issuing stock via `warehouseService.pickAndIssueFromWarehouseInTx` / `inventoryService.postIssueInTx`, and emitting `DEBIT_RETURN_MEMO` AP handoffs.
- Structured Commitments (`purchase_commitments`), AP 3-way match accrual handoffs (`purchase_ap_handoffs`), chronological immutable history (`purchase_document_events`), and the `/purchasing` Next.js workspace.

---

## 2. Implemented Scope & Key Artifacts

### 2.1 Architecture & Database Persistence
- **ADR-021:** [ADR-021-purchasing-and-procurement.md](./adr/ADR-021-purchasing-and-procurement.md)
- **SQL Migration:** [0017_init_purchasing_and_procurement.sql](../database/migrations/0017_init_purchasing_and_procurement.sql) & [0017_init_purchasing_and_procurement.down.sql](../database/migrations/0017_init_purchasing_and_procurement.down.sql):
  - Seeds 10 canonical Phase 23 `purchase.*` permissions (alongside 3 `purchase.order.*` permissions from `0005`) and backfills `OWNER`, `ORG_ADMIN`, `FINANCE_MANAGER`, `INVENTORY_OPERATOR`, and `VIEWER`.
  - Creates **13 `FORCE ROW LEVEL SECURITY` tables** under `erp_app_runtime`:
    - `purchase_requisitions`, `purchase_requisition_lines`, `purchase_orders`, `purchase_order_lines`, `goods_receipts`, `goods_receipt_lines`, `purchase_returns`, `purchase_return_lines`, `purchase_commitments`, `purchase_ap_handoffs`, `purchase_document_events`, `purchase_idempotency_records`, `purchase_sequence_counters`.
  - Installs PostgreSQL trigger `trg_purchase_document_events_immutable` blocking edits/deletes on chronological history events.

### 2.2 Shared Contracts, Warehouse Composability & Backend Module
- [permissions.js](../shared/constants/permissions.js), [purchasingSchemas.js](../shared/contracts/purchasingSchemas.js), [index.js](../shared/index.js): Export all 13 `purchase.*` permissions, `SOD_PR_MAKER_CHECKER`, `SOD_PO_MAKER_CHECKER`, `SOD_PURCHASE_RETURN_APPROVAL`, and Zod contracts.
- [warehouse.service.js](../server/src/modules/warehouse/application/warehouse.service.js): Exposes `receiveIntoWarehouseInTx` and `pickAndIssueFromWarehouseInTx` for atomic intra-transaction stock and bin/lot/serial updates.
- `server/src/modules/purchasing/` ([index.js](../server/src/modules/purchasing/index.js), [engine.js](../server/src/modules/purchasing/domain/engine.js), [purchasing.repository.js](../server/src/modules/purchasing/infrastructure/repositories/purchasing.repository.js), [purchasing.service.js](../server/src/modules/purchasing/application/purchasing.service.js), [purchasing.routes.js](../server/src/modules/purchasing/api/purchasing.routes.js)), wired into [app.js](../server/src/app.js), [openapi.js](../server/src/api/documentation/openapi.js), and [projection.js](../server/src/modules/search/domain/projection.js).

### 2.3 Frontend Purchasing Workspace (`/purchasing`)
- [purchasingService.js](../client/src/services/purchasingService.js), [services/index.js](../client/src/services/index.js), [page.jsx](../client/src/app/purchasing/page.jsx), [purchasing.module.css](../client/src/app/purchasing/purchasing.module.css), [routes.config.js](../client/src/config/routes.config.js), [navigation.config.js](../client/src/config/navigation.config.js), [breadcrumbs.js](../client/src/navigation/breadcrumbs.js).

---

## 3. Verification & Test Evidence

| Verification Check | Result | Scope & Observed Output |
| :--- | :--- | :--- |
| `policy:check` | **PASSED** | `495` files scanned cleanly (JS-only, No-Tailwind, module boundaries, secrets) |
| `migrations:check` | **PASSED** | `17` sequential SQL migrations verified (`0001`–`0017`) |
| `eslint .` & `prettier --check .` | **PASSED** | `0` errors, `0` warnings |
| Unit Tests (`tests/unit`) | **PASSED** | `23 / 23` files, `89 / 89` tests passed (`5.65s`), including [purchasingEngine.test.js](../tests/unit/server/purchasingEngine.test.js) (`4 / 4`) |
| Full Vitest Suite (Unit + API + Live PG) | **PASSED** | `42 / 42` files, `122 / 122` tests passed (`29.69s`), including [purchasingLifecycle.test.js](../tests/integration/purchasing/purchasingLifecycle.test.js) (`1 / 1`) |
| Phase Verification Suites (`test:phases`) | **PASSED** | `24 / 24` suites (`test_phase_0.js`..`test_phase_23.js`); `test_phase_23.js` `21 / 21` passed |
| Production Client Build (`next build`) | **PASSED** | `29` routes built cleanly including `/purchasing` |
| Dependency Security Audit (`npm audit --audit-level=high`) | **PASSED** | `0` high/critical vulnerabilities |

### 3.1 Live PostgreSQL End-to-End Lifecycle & Negative Security Proofs
Verified in [tests/integration/purchasing/purchasingLifecycle.test.js](../tests/integration/purchasing/purchasingLifecycle.test.js) against live PostgreSQL (`erp_app_runtime` with `FORCE ROW LEVEL SECURITY`):
1. Enforced SoD maker-checker blocks on requisitions, purchase orders, and purchase returns (`403 SOD_VIOLATION`) even when both actors share `ORG_ADMIN`.
2. Verified PR-to-PO conversion (`CONVERTED`), capturing `NET30` supplier payment terms snapshot cleanly.
3. Proved post-approval PO modification revokes prior approval (`APPROVED -> DRAFT`, `approvalRevision: 2`, prior `OPEN` commitment released) and blocks receiving (`422`) until independently re-approved.
4. Verified partial GRN with `DAMAGED` discrepancy (`received: 6, accepted: 5, rejected: 1`) incremented inventory strictly by accepted quantity (`5.0000`), idempotency key deduplicated replay (`idempotentReplay: true`) and blocked mismatched retries (`409`), failed receipt exceeding bin `maxCapacityQty` rolled back atomically (`APPROVED`, `0` receipts), and final replacement GRN (`5.0000`) closed PO cleanly to `RECEIVED` (`10.0000` on-hand).
5. Proved Purchase Return (`2.0000`) deducted stock cleanly to `8.0000` via single inventory ledger (`POST /inventory/reconcile -> MATCHED`), emitted `DEBIT_RETURN_MEMO` (`-120.0000`), enforced immutable history logs, and isolated Tenant B (`404`).
