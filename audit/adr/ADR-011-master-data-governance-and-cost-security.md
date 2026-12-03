# ADR-011: Master Data Governance, Shared Party/Catalog Ownership & Cost Security

* **Status:** Approved by Specification (`docs/PHASES.md` Phase 13, `docs/13-DATA-MODEL.md`, `docs/26-USER-ROLES-PERMISSIONS-SPECIFICATION.md`, `docs/PRD/Master_ERP_Web_Platform_PRD_100plus_pages.md` Sec 79)
* **Date:** December 2026
* **Phase:** Phase 13 — Master Data and Reference-Data Foundation

## Context
Downstream verticals (Inventory, Warehouses, Purchasing, Sales, POS, CRM, Accounting, Billing) all rely on consistent definitions for products, services, variants, barcodes, units of measure, categories, brands, customers, suppliers, reusable contacts/addresses, currencies, payment terms, and tax profiles. Without a single shared platform foundation, individual modules risk creating conflicting tables, bypassing cost visibility rules, or breaking historical accounting references via destructive deletes.

## Options Considered
* **Option A: Centralized Master-Data & Reference-Data Foundation (`server/src/modules/master-data/`)** backed by normalized PostgreSQL tables (`0007`) with `FORCE ROW LEVEL SECURITY`, composite tenant/scope foreign keys, soft archiving, cost-permission separation, and a public module facade (`index.js`).
* **Option B: Module-local copies** inside Purchasing (`suppliers`), Sales (`customers`), and Inventory (`items`). Rejected cleanly by `docs/PHASES.md` Phase 13 and Master PRD Section 79.

## Decision
**Adopt Option A:**
1. **Single Authoritative Ownership & Public Facade:** Authoritative persistence for shared reference entities, catalog items, and customer/supplier profiles resides under `server/src/modules/master-data/`. Future modules import lookup/validation helpers exclusively through `server/src/modules/master-data/index.js`.
2. **Database Precision, Archiving & Scope Constraints:**
   * All monetary fields (`selling_price`, `standard_cost`, `credit_limit`) use `NUMERIC(20, 4)`; conversion/exchange/tax multipliers (`conversion_factor`, `exchange_rate`, `rate_percent`, `discount_percent`) use `NUMERIC(18, 6)` paired with `decimal.js` string serialization (`shared/utils/money.js`).
   * Entities use `status` (`ACTIVE`, `INACTIVE`, `ARCHIVED` + `archived_at`) and optimistic concurrency (`version` + `If-Match`) rather than destructive deletion so historical orders, stock movements, and journal entries remain intact.
   * Optional `company_id` / `branch_id` ownership columns reference `companies(organization_id, id)` and `branches(organization_id, id)` via composite tenant foreign keys alongside mandatory `FORCE ROW LEVEL SECURITY`.
3. **Reusable Contacts & Addresses:** Dedicated normalized `master_contacts` and `master_addresses` link via `party_contacts` and `party_addresses` rather than duplicating contact/address blobs across party records.
4. **Product Cost vs. Selling Price Separation (`docs/26` Sec 201–203):**
   * Dot-notation permissions separate `products.catalog.view`, `products.price.manage`, `products.cost.view`, and `products.cost.edit`.
   * Product serializers omit `standardCost` / `costOverride` / margin indicators whenever the caller lacks `products.cost.view`; attempts to supply or alter cost fields without `products.cost.edit` fail closed (`403 Forbidden`).
5. **Duplicate Detection, Import Validation & Phase 14 Hooks:**
   * Canonical normalized keys prevent duplicate SKUs, barcodes, tax numbers, and customer/supplier codes cleanly (`409 Conflict` / `DUPLICATE_RESOURCE`).
   * Bulk imports support dry-run validation (`VALIDATE_ONLY`) before atomic commit (`COMMIT`), with `attachment_refs JSONB` extension hooks ready for Phase 14 document management integration.

## Consequences
* Downstream operational modules consume one audited, tenant-isolated, duplicate-safe business catalog without redefining reference entities.
* Cost/margin exposure is structurally prevented at API serialization and service boundaries rather than UI-only hiding.
