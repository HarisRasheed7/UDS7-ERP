# ADR-020: Multi-Warehouse Hierarchy, Access Controls, In-Transit Transfers, Put-Away/Picking & Traceability

* **Status:** Approved by Specification (`docs/PHASES.md` Phase 22, `docs/13-DATA-MODEL.md` Sec 12–13 & 38–42, `docs/14-API-SPECIFICATION.md` Sec 241 & 566, `docs/26-USER-ROLES-PERMISSIONS-SPECIFICATION.md` Sec 22, 26–27, 468–512 & 814–845)
* **Date:** December 2026
* **Phase:** Phase 22 — Warehouse and Location Management (Part III Core Business Modules)

## Context
With the authoritative stock movement ledger delivered in Phase 21 (`inventory`), organizations need multi-warehouse operations: hierarchical internal storage bins (`Warehouse -> Zone -> Aisle -> Rack -> Shelf -> Bin`), source/destination warehouse authorization controls, multi-step inter-warehouse transfer workflows (draft/request/approve/dispatch/receive with in-transit visibility), guided put-away and FEFO/FIFO picking tasks, and batch/lot, unique serial, and expiry traceability — **without duplicating stock ledger calculations or bypassing Phase 21 balance invariants**.

## Options Considered
* **Option A: Authoritative Warehouse Module (`server/src/modules/warehouse/`) Layered Directly Over Phase 21 `inventoryService` (`modules/inventory/index.js`):**
  Every `warehouse` binds 1:1 to a `locations(id)` row (`location_type = 'WAREHOUSE'`), while an organization-scoped virtual `SYS-IN-TRANSIT` location (`location_type = 'OTHER'`) carries stock physically between `DISPATCH` and `RECEIVE` using Phase 21 `postTransferInTx` inside the caller's PostgreSQL transaction. Hierarchical storage bins (`warehouse_bins`), bin stock placements (`warehouse_bin_balances`), bin tasks (`PUTAWAY`, `PICK`, `BIN_TRANSFER`), warehouse operator grants (`warehouse_access_grants` paired with ABAC `WAREHOUSE` scopes), and lot/serial/expiry registries (`warehouse_lots`, `warehouse_serials`, `warehouse_trace_events`) sit cleanly alongside Phase 21 without duplicating stock math.
* **Option B: Maintain separate independent stock quantity tables inside `warehouse`.** Rejected by `docs/PHASES.md` Phase 22 ("Integrate with inventory transactions rather than duplicating stock logic") because dual ledgers drift under concurrency, break Phase 21 reconciliation (`inventory_reconciliation_runs`), and weaken PostgreSQL balance guard triggers.

## Decision
**Adopt Option A:**
1. **Separate Warehouse Semantics Bound 1:1 to `locations` (`docs/13` Sec 12–13):**
   * `warehouses` extends physical facilities with `warehouse_type` (`FULFILLMENT`, `DISTRIBUTION`, `COLD_STORAGE`, `MANUFACTURING`, `RETAIL_BACKROOM`, `QUARANTINE`), `picking_strategy` (`FEFO`, `FIFO`, `MANUAL`), `restrict_to_assigned_users`, and operational settings.
   * `warehouse_bins` models arbitrary-depth parent/child storage hierarchies (`ZONE`, `AISLE`, `RACK`, `SHELF`, `BIN`, `RECEIVING_DOCK`, `STAGING`, `PACKING`, `DISPATCH`, `QUARANTINE`, `DAMAGED`) with capacity constraints (`max_capacity_qty`), barcodes, pick priority, and active/locked/archived states.
2. **Non-Bypassable Source & Destination Warehouse Access Control (`docs/26` Sec 26–27):**
   * Warehouse operations evaluate **both** Phase 09 RBAC + ABAC `WAREHOUSE` / `BRANCH` / `COMPANY` / `ORGANIZATION` scopes **and** `warehouse_access_grants` (per-user view/receive/issue/transfer-out/transfer-in/bin-ops grants with optional expiration) whenever `restrict_to_assigned_users` is enabled or explicit warehouse scoping is enforced.
   * Inter-warehouse transfers independently authorize BOTH `sourceWarehouse` (`canTransferOut`) AND `destinationWarehouse` (`canTransferIn`) — unauthorized access to either fails closed with `403 Forbidden`.
3. **Zero-Duplication Stock Movement & Controlled Transfer Workflows (`docs/PHASES.md` Phase 22):**
   * `inventory` exposes minimal composable `postReceiptInTx`, `postIssueInTx`, and `postTransferInTx` primitives via `server/src/modules/inventory/index.js`.
   * Multi-step `warehouse_transfers` (`DRAFT -> REQUESTED -> APPROVED -> DISPATCHED -> PARTIALLY_RECEIVED -> RECEIVED`, or `REJECTED` / `CANCELLED`) execute:
     * `DISPATCH`: posts an atomic Phase 21 `TRANSFER` (`sourceWarehouse.location_id -> SYS-IN-TRANSIT`), protecting negative-stock/period-lock invariants and conserving tenant stock in transit.
     * `RECEIVE`: posts an atomic Phase 21 `TRANSFER` (`SYS-IN-TRANSIT -> destinationWarehouse.location_id`) and allocates received stock into destination dock/storage bins.
     * `QUICK_TRANSFER`: executes single-step `sourceWarehouse -> destinationWarehouse` via `postTransferInTx` inside one transaction.
4. **Put-Away, FEFO/FIFO Picking & Lot/Serial/Expiry Traceability:**
   * `warehouse_tasks` (`PUTAWAY`, `PICK`, `BIN_TRANSFER`) tracks directed internal bin allocations, validates bin capacities and bin statuses, checks uncommitted/unassigned receiving quantities cleanly, and updates `warehouse_bin_balances`.
   * `warehouse_lots`, `warehouse_serials`, and immutable `warehouse_trace_events` enforce unique active serials per product inside an organization, block picking/shipping of `QUARANTINED`, `RECALLED`, or expired lots, rank FEFO (`expiry_date ASC NULLS LAST`) / FIFO picks, and provide full end-to-end genealogy traces.

## Consequences
* Total tenant stock across warehouses + `SYS-IN-TRANSIT` reconciles 100% through Phase 21's immutable `inventory_stock_movements` ledger.
* Purchasing (Phase 23) and Sales/Fulfillment (Phase 25) gain ready-to-use warehouse receiving docks, FEFO picking, bin traceability, and warehouse-scoped authorization.
