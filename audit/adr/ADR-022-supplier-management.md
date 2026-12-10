# ADR-022: Unified Supplier Lifecycle Governance, Restricted Banking Controls, Performance Scoring & Purchasing/AP Connectivity

* **Status:** Approved by Specification (`docs/PHASES.md` Phase 24, `docs/modules/23-MODULES-SPECIFICATION.md` Sec 14, `docs/26-USER-ROLES-PERMISSIONS-SPECIFICATION.md`, `audit/PHASE-01-REQUIREMENTS-CATALOGUE.md`)
* **Date:** December 2026
* **Phase:** Phase 24 — Supplier Management (Part III Core Business Modules)

## Context
Phase 13 introduced the foundational `suppliers`, `master_contacts`, `master_addresses`, `party_contacts`, and `party_addresses` tables, and Phase 23 connected `purchase_orders`, `goods_receipts`, `purchase_returns`, `purchase_commitments`, and `purchase_ap_handoffs` directly to `suppliers(organization_id, id)`. Organizations now require full supplier lifecycle governance — approval workflows, credit limits and holds, restricted-field access for sensitive tax/banking settlement attributes, supplier-specific catalog pricing/lead-time agreements, compliance document tracking, automated supplier performance KPIs from live PO/GRN/return history, duplicate detection, and immutable change auditing — **strictly without duplicating supplier identities**.

## Options Considered
* **Option A: Supplier Relationship & Governance Module (`server/src/modules/suppliers/`) Bound 1:1 to Canonical `suppliers(organization_id, id)`:**
  * Retain `suppliers` (migration `0007`) as the single canonical vendor identity across Master Data, Purchasing, Warehouse Lots, and Future Accounts Payable.
  * Layer normalized 1:1 financial/governance state (`supplier_governance_profiles`), supplier SKU agreements (`supplier_catalog_items`), compliance documents (`supplier_compliance_documents` optionally linked to Phase 14 Vault `documents`), periodic scorecards (`supplier_performance_reviews`), and append-only audit timelines (`supplier_change_events`) strictly keyed by `(organization_id, supplier_id)` with `FORCE ROW LEVEL SECURITY`.
  * Enforce field-level security (`suppliers.financial.view` / `suppliers.financial.manage`) so unauthorized callers see sanitized profiles with banking/IBAN/settlement fields redacted (`403` on write attempt), while buyers/purchasing service honor `approval_status` & `credit_hold` guards without duplicating vendor rows.
* **Option B: Create a separate `vendors` or `procurement_suppliers` master table.** Rejected explicitly by `docs/PHASES.md` Phase 24 ("Connect supplier data to purchasing/AP without duplicating identities") because dual vendor identities drift across POs, receipts, search indexes, and AP subledgers.

## Decision
**Adopt Option A:**
1. **Single Canonical Identity (`0007 suppliers` + `0018 supplier_governance_profiles`):**
   * Every supplier profile record references `suppliers(organization_id, id)` via composite unique FK.
   * Governance state models `onboarding_status` (`DRAFT -> PENDING_APPROVAL -> APPROVED / REJECTED`), operational hold flags (`credit_hold`, `credit_limit`, `hold_reason`, `on_hold_at`), `payment_term_id` inheritance/overrides, and restricted settlement attributes (`bank_name`, `bank_account_number`, `bank_routing_code`, `iban`, `swift_code`, `withholding_tax_rate_pct`, `tax_exempt`).
2. **Restricted-Field Access & SoD Approval Governance (`docs/PHASES.md` Phase 24):**
   * Sensitive banking/settlement & credit-limit mutations require `suppliers.financial.manage`; viewing unmasked banking/settlement fields requires `suppliers.financial.view` (otherwise redacted/masked cleanly in all read responses and omitted from search projections).
   * Onboarding approval and bank/credit-limit changes enforce maker-checker Separation of Duties (`SOD_SUPPLIER_APPROVAL`, `suppliers.profile.approve`).
   * Enhanced duplicate detection spans `supplier_code`, normalized `name`, `tax_number`, `email`, and `iban` / `bank_account_number`.
3. **Purchasing & AP Connectivity + Live Performance Metrics:**
   * `purchasing.service.js` consults canonical supplier governance (`credit_hold` / `SUSPENDED` / `REJECTED`) before issuing new Purchase Orders so supplier holds propagate immediately to downstream procurement without duplicate vendor sync jobs.
   * Live supplier KPIs aggregate directly from `purchase_orders`, `goods_receipts`, `goods_receipt_lines`, `purchase_returns`, `purchase_commitments`, and `purchase_ap_handoffs`: total POs, total spend, open commitments, pending AP handoffs, defect/rejection rate %, return rate %, and on-time receipt performance.

## Consequences
* One `supplierId` serves Master Data, Search, Warehouses, Purchasing, AP Handoffs, Documents, and Supplier Relationship Scorecards uniformly.
* Sensitive vendor bank accounts/IBANs are protected against unauthorized reads/modifications (preventing vendor payment diversion fraud) and leave an immutable PostgreSQL audit trail.
