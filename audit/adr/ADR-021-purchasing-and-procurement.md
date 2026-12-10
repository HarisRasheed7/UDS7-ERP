# ADR-021: Traceable Purchasing & Procurement Lifecycle, Authoritative Receipt Integration & AP Handoff Contracts

* **Status:** Approved by Specification (`docs/PHASES.md` Phase 23, `docs/modules/23-MODULES-SPECIFICATION.md` Sec 13, `docs/12-WORKFLOW-APPROVAL-ENGINE.md` Sec 88, `docs/13-DATA-MODEL.md`, `docs/26-USER-ROLES-PERMISSIONS-SPECIFICATION.md`, `audit/PHASE-01-REQUIREMENTS-CATALOGUE.md` REQ-PUR-001)
* **Date:** December 2026
* **Phase:** Phase 23 — Purchasing and Procurement (Part III Core Business Modules)

## Context
With authoritative inventory movements (Phase 21) and multi-warehouse bin/lot/serial operations (Phase 22) in place, organizations require a complete, traceable procurement lifecycle spanning Purchase Requisitions (`PR`), Purchase Orders (`PO`) with supplier commercial terms and maker-checker approval, Goods Receipts (`GRN`) supporting partial receipts and discrepancy recording, Purchase Returns (`PRT`), and downstream Commitments + Accounts Payable (`AP`) handoff contracts — **without duplicating stock ledger calculations or corrupting inventory balances on failed or duplicate submissions**.

## Options Considered
* **Option A: Modular Purchasing Engine (`server/src/modules/purchasing/`) Integrating Single-Transaction Inventory/Warehouse Primitives + Immutable History & Outbox AP Contracts:**
  * Purchasing owns its commercial lifecycle tables (`purchase_requisitions`, `purchase_requisition_lines`, `purchase_orders`, `purchase_order_lines`, `goods_receipts`, `goods_receipt_lines`, `purchase_returns`, `purchase_return_lines`, `purchase_commitments`, `purchase_ap_handoffs`, `purchase_document_events`, `purchase_idempotency_records`, `purchase_sequence_counters`) strictly protected by `FORCE ROW LEVEL SECURITY`.
  * Goods Receipts and Purchase Returns mutate stock **only** inside the same `withTenantTransaction` PostgreSQL transaction by calling `warehouseService.receiveIntoWarehouseInTx` / `warehouseService.pickAndIssueFromWarehouseInTx` (when targeting a managed `warehouseId` / storage bin / lot / serial) or `inventoryService.postReceiptInTx` / `inventoryService.postIssueInTx` (when targeting a generic `locationId`), both routing cleanly through Phase 21's immutable ledger.
  * Approval edits invalidate prior approvals cleanly (`PENDING_APPROVAL` / fresh approval required when price, supplier, terms, or line quantities change after approval).
  * Commitments track encumbered PO balances (`OPEN -> PARTIALLY_LIQUIDATED -> LIQUIDATED / RELEASED`) and GRN/PRT postings emit structured `purchase_ap_handoffs` rows (`PENDING_AP_MATCH`) plus `TenantOutboxRunner` events for Finance 3-way matching without coupling Purchasing directly to Accounting internal tables.
* **Option B: Maintain separate purchasing stock counters or mutate `inventory_stock_balances` outside `inventoryService`.** Rejected because dual stock writers violate `audit/PHASE-02-MODULE-MAP.md` invariant #3, fail Phase 21 reconciliation, and break atomic rollback when stock/bin/period-lock validations reject a receipt.

## Decision
**Adopt Option A:**
1. **End-to-End Traceable Lifecycle (`PR -> PO -> GRN -> PRT`):**
   * `purchase_requisitions` (`DRAFT -> SUBMITTED -> APPROVED / REJECTED -> PARTIALLY_CONVERTED -> CONVERTED / CANCELLED`) tracks requester, SoD approver, needed-by date, department/branch scope, and line `converted_qty`.
   * `purchase_orders` (`DRAFT -> PENDING_APPROVAL -> APPROVED -> PARTIALLY_RECEIVED -> RECEIVED / CLOSED / REJECTED / CANCELLED`) snapshots supplier identity, `payment_term_id`, payment term code/days, `currency_code`, `exchange_rate`, `lead_time_days`, expected delivery date, destination warehouse/location, `tax_profile_id` / tax breakdown, and optimistic concurrency `version`.
   * Post-approval edits to an `APPROVED` PO prior to receipt are explicitly governed: structural/financial edits revoke prior approval (`status -> DRAFT`, clearing `approved_by` and `approved_at`) and log a `REVISION_INVALIDATED_APPROVAL` history event so unauthorized post-approval price/qty inflation is impossible.
2. **Authoritative Single Posting Path & Discrepancy Handling:**
   * Receiving (`GRN`) locks the PO and PO lines (`SELECT ... FOR UPDATE`), validates `acceptedQty + rejectedQty === receivedQty`, enforces configurable over-delivery tolerance (`over_delivery_tolerance_pct`, default `0%`), records itemized shortages / over-deliveries / damaged / QC holds (`discrepancy_type`, `discrepancy_qty`, `discrepancy_reason`), and posts **only `acceptedQty`** atomically through Phase 22/21 stock primitives inside the same DB transaction. Any period-lock, capacity, duplicate serial, or RBAC/warehouse-access failure rolls back the entire GRN cleanly with zero stock mutation and zero partial commitment liquidation.
   * Duplicate GRN / PRT submissions bearing the same `Idempotency-Key` replay deterministically (`purchase_idempotency_records`) for identical payloads and return `409 Conflict` if reused with a mutated payload.
3. **Purchase Returns, Document History & AP Handoff Contracts:**
   * Purchase Returns (`DRAFT -> PENDING_APPROVAL -> APPROVED -> POSTED / CANCELLED`) enforce returnable quantity bounds against accepted GRN/PO quantities, enforce SoD maker-checker (`SOD_PURCHASE_RETURN_APPROVAL`), issue returned stock through the single authoritative inventory/warehouse issue path, and emit `CREDIT_DEBIT_NOTE` AP handoffs.
   * `purchase_document_events` records every status transition, approval decision, edit reset, receipt posting, discrepancy, return, and cancellation chronologically via an append-only immutability trigger (`enforce_purchase_event_immutability`).

## Consequences
* Every inventory delta caused by purchasing traces 1:1 to a `goods_receipts` or `purchase_returns` document ID inside `inventory_stock_movements` and `warehouse_trace_events`.
* Finance / Accounts Payable modules (Phase 28+) consume `purchase_commitments` and `purchase_ap_handoffs` contracts cleanly for 3-way matching without coupling to Purchasing's write transactions.
