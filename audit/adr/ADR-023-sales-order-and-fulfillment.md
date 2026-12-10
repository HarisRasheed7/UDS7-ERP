# ADR-023: Standard Sales Lifecycle, Atomic Stock Reservations, Price/Discount Controls & Invoicing Handoffs

* **Status:** Approved by Specification (`docs/PHASES.md` Phase 25, `docs/modules/23-MODULES-SPECIFICATION.md` Sec 10, `docs/13-DATA-MODEL.md`, `docs/26-USER-ROLES-PERMISSIONS-SPECIFICATION.md`, `audit/PHASE-01-REQUIREMENTS-CATALOGUE.md` REQ-SALE-001)
* **Date:** December 2026
* **Phase:** Phase 25 — Sales Order and Fulfillment Management (Part III Core Business Modules)

## Context
With core inventory movements (Phase 21), multi-warehouse picking/bins/lots (Phase 22), purchasing (Phase 23), and supplier management (Phase 24) operational, organizations require a standardized **Sales Order and Fulfillment Lifecycle** prior to specialized POS (Phase 26) and e-commerce channels: Quotations -> Sales Orders -> Stock Reservations -> Partial/Full Fulfillment & Delivery Handoffs -> Invoicing Handoffs (AR Readiness) -> Sales Returns -> Cancellation -> Customer History, **strictly integrating with Inventory and Warehouse stock ledgers without duplicate stock math or ad hoc balance side effects**.

## Options Considered
* **Option A: Modular Sales Engine (`server/src/modules/sales/`) Integrated Transactionally with Phase 21 Reservations/Issues, Phase 22 Warehouse FEFO Picking & Phase 13 Canonical Customers:**
  * Quotations (`sales_quotations` + lines), Orders (`sales_orders` + lines), Deliveries/Shipments (`sales_deliveries` + lines), Sales Returns (`sales_returns` + lines), Invoicing Handoffs (`sales_invoicing_handoffs`), and Append-Only History (`sales_document_events`) live cleanly inside `sales` with `FORCE ROW LEVEL SECURITY`.
  * Confirming a Sales Order checks active `customers` + `credit_limit` exposure, checks `sales.price.override` / `sales.discount.apply` / `sales.discount.approve` permissions, and atomically creates `inventory_stock_reservations` via `inventoryService.createReservationInTx` inside the exact same PostgreSQL transaction (`order_line.inventory_reservation_id`).
  * Partial/full Delivery posting atomically issues committed stock strictly through `warehouseService.pickAndIssueFromWarehouseInTx` or `inventoryService.postIssueInTx` (passing `reservationId`), fulfilling and decrementing reservations + stock ledger atomically and emitting `INVOICE_SALE` AR handoffs (`sales_invoicing_handoffs`).
  * Cancellation of open/partially-fulfilled orders releases remaining unfulfilled reservations cleanly via `inventoryService.releaseReservationInTx`.
  * Sales Returns bounded strictly by `delivered_qty - returned_qty` post stock receipts cleanly via `inventoryService.postReceiptInTx` / `warehouseService.receiveIntoWarehouseInTx` (for restockable returns) and emit `CREDIT_NOTE` AR handoffs.
* **Option B: Maintain separate reservation counters inside `sales`.** Rejected because independent reservation tables drift from `inventory_stock_balances.reserved_qty`, fail Phase 21 reconciliation, and allow overselling concurrent inventory.

## Decision
**Adopt Option A** so `sales` acts purely as the commercial lifecycle, pricing/discount authority, and AR handoff producer while Phase 21/22 remain the single source of truth for inventory availability, reservations, picking, and stock balances.

## Consequences
* Partial fulfillment, returns, and order cancellations reconcile 100% through `POST /api/v1/inventory/reconcile`.
* Accounting / Receivables modules (Phase 29+) and POS (Phase 26) inherit validated pricing, discount, reservation, delivery, and invoicing handoff contracts cleanly.
