# Suggested Commercial SaaS & Enterprise Features Roadmap

**Document Purpose:** Curated product and commercial capability roadmap capturing high-value features beyond the core roadmap in `docs/PHASES.md` that transform **UDS7 Enterprise** into a turnkey, multi-tenant, white-label B2B SaaS ERP and Commerce platform.

> **Architectural Alignment:**
> - Pairs with `docs/SUGGESTED-TECH.md` (technical infrastructure & companion stack recommendations).
> - Preserves all core engineering invariants: **pure JavaScript**, **CSS Modules + `tokens.css`** (zero Tailwind CSS), **Fastify `/api/v1` modular monolith**, **PostgreSQL `FORCE ROW LEVEL SECURITY`**, exact **`NUMERIC(20, 4)` / `decimal.js`** arithmetic, and immutable financial/audit ledgers.
> - Domain examples such as `www.uds7enterpriseerp.com`, `alicosmetics`, and `shop.alicosmetics.com` in this document are **illustrative placeholders**.

---

## 1. SaaS Platform Operator Control Plane (Super-Admin Layer)

Core Phases 01–86 focus primarily on operations *inside* a tenant organization. To run **UDS7 Enterprise** commercially for hundreds or thousands of independent businesses, add a strictly isolated **Platform Operator Control Plane**:

- **Self-Serve Tenant Onboarding & Industry Setup Wizard:** New businesses register online, choose an Industry Template Pack (Retail, Wholesale, Cosmetics/D2C, Manufacturing, Services), and automatically provision their default Chart of Accounts, system roles, initial tax settings, and storefront slug.
- **Subscription Plans & Entitlement Gating:** Plan tiers (`Starter`, `Growth`, `Enterprise`, `Custom`) controlling active ERP modules, max users/branches/warehouses, SKU limits, file storage quotas, and custom-domain hosting eligibility.
- **Metered Usage & Automated SaaS Billing:** Monthly/annual recurring invoices, seat/transaction metering, trial expiration workflows, grace periods, read-only lock mode on overdue accounts, and payment gateway webhook reconciliation.
- **Audited Support Access (Impersonation with Consent):** Time-boxed, tenant-approved, tamper-evident support sessions logged directly to immutable `audit_logs` so platform engineers can troubleshoot issues without bypassing tenant consent.

---

## 2. External Customer & Supplier Self-Service Portals

Keep external portal identities, sessions, and permissions cleanly separated from internal ERP staff RBAC:

### 2.1 B2B Wholesale Customer Portal
- Browse tenant-specific price lists, tier discounts, and contract catalogs.
- One-click **Reorder** from past Sales Orders and live order/delivery tracking.
- Check live open invoices, credit limit utilization, and download PDF invoices/statements.
- Submit online **Pay-Now** payments and self-service **RMA / Return Requests** tied to Sales (`Phase 25`) and AR (`Phase 30`).

### 2.2 Vendor / Supplier Portal
- View issued Purchase Orders (`Phase 23`), confirm acceptance, and update expected delivery dates.
- Upload packing slips and vendor invoice PDFs to pre-populate draft **Phase 31 AP Bills** (accelerating PO -> GRN -> Bill 3-way matching).
- Track AP bill approval status, payment schedules, withholding tax certificates, and downloadable remittance advices.

---

## 3. Hosted Storefront Studio, Custom Domains & Omnichannel Commerce

Building on **Section 8.8** of `docs/SUGGESTED-TECH.md` (subdomains such as `<tenant-slug>.<platform-domain>`, path fallback `<platform-domain>/store/<tenant-slug>`, and DNS-verified CNAME custom domains such as `shop.alicosmetics.com`):

- **No-Code Storefront Theme & Page Studio:** Visual homepage sections, hero banners, featured collections, custom navigation links, and brand palette overrides wired cleanly into `tokens.css` variables.
- **Automated Storefront SEO:** Editable product/category URL slugs, meta titles/descriptions, OpenGraph tags, structured product schema (`JSON-LD`), and dynamically served per-tenant `sitemap.xml` / `robots.txt`.
- **Unified Promotions, Coupons & Loyalty Engine:** Promo codes, percentage/fixed discounts, bundle/BOGO rules, gift cards, and loyalty points shared identically across in-store **POS (`Phase 26`)** and **Online Storefront (`Phase 54`)**.
- **Abandoned Cart Recovery & Public Order Tracking:** Automated scheduled follow-ups (email/WhatsApp) plus a public `"Track My Order"` lookup (order number + verification phone/email) exposing shipping status without leaking internal ERP data.

---

## 4. Online Payment Gateways & Regional E-Invoicing Compliance

### 4.1 Multi-Gateway Online Checkout & Pay-Now Invoice Links
- Embedded `"Pay Online"` buttons on AR Invoices, Customer Statements, and Storefront Checkout.
- Pluggable gateway adapters (Stripe, PayPal, regional wallets/card processors) verifying HMAC/webhook signatures and deduplicating callbacks idempotently straight into **AR Receipts (`Phase 30`)** and **Cash/Bank Clearing (`Phase 32`)**.

### 4.2 Government E-Invoicing & Fiscal Authority Adapters
- Modular e-invoicing compliance hooks for jurisdictions requiring real-time clearance, cryptographic invoice signing, or QR validation (e.g., ZATCA Phase 2, Peppol UBL, GST e-Invoice, FBR Digital Invoicing).
- Immutable storage of authority UUIDs, clearance statuses, QR payloads, and XML artifacts linked to posted AR/POS invoices.

---

## 5. WhatsApp Business, SMS & Visual Document Designer

### 5.1 Omnichannel Messaging (`Phase 18` Extension)
- **WhatsApp Business Cloud API & SMS Adapters:** High-engagement channels for retail, wholesale, and D2C commerce:
  - Instant order confirmations, delivery updates, and digital receipts (POS & Online).
  - One-click **AR Overdue Dunning Reminders** including PDF statement & Pay-Now link.
  - Approval alerts for Managers/Checkers and PO PDFs sent directly to Suppliers.
- Strict tenant-level consent/opt-out flags (`CRM` & notification preferences) enforced before dispatch.

### 5.2 Visual Document & Label Template Studio
- Drag-and-drop / token-based HTML-to-PDF layout editor supporting company logo, header/footer legal notes, tax registration details, signature blocks, and dynamic placeholders (`{{documentNumber}}`, `{{customerName}}`, `{{lines}}`, `{{qrCode}}`) for:
  - Invoices, Quotes, Sales Orders, Purchase Orders, Goods Receipts, Payment Vouchers, Customer/Supplier Statements, and **80mm Thermal POS Receipts**.

---

## 6. Shipping Carrier Connectors & Thermal Label Studio

- **Live Courier & Freight Integrations:** Rate shopping at Sales/Storefront checkout, automated airway bill (AWB) / shipping label PDF generation, live tracking webhooks, and **Cash-on-Delivery (COD)** courier settlement reconciliation into **Phase 32 Cash & Banking**.
- **Barcode & Warehouse Sticker Printing:** Ready-to-print label sheets and thermal rolls for SKU barcodes (`EAN-13`, `Code128`), batch/lot stickers, and warehouse bin shelf `QR` labels (`Phase 22`).

---

## 7. Migration Wizards, Onboarding Checklists & Privacy Governance

### 7.1 Guided Dry-Run Data Importer (Switching from Excel, QuickBooks, Tally, or Odoo)
- Multi-step upload wizard for CSV/Excel (`.xlsx`) with automatic column mapping, unit/tax normalization, dry-run error highlighting, and atomic transactional commit for:
  - Products, categories, barcodes, and opening stock quantities/valuation;
  - Customers and Suppliers with opening AR/AP balances;
  - Chart of Accounts and opening GL Trial Balance.

### 7.2 First-Run Dashboard Setup Checklist
- Persistent guided checklist on the main ERP home screen tracking completion (`Configure Company & Fiscal Year` -> `Set Up COA & Tax` -> `Add Warehouse & First Product` -> `Launch POS / Storefront`), dramatically reducing time-to-value for new tenants.

### 7.3 Privacy Erasure vs. Immutable Financial Retention
- Automated PII anonymization workflow (`GDPR` / local data-protection compliance) that redacts personal customer/lead contact data upon verified request **while preserving immutable invoice numbers, tax amounts, stock movements, and GL audit integrity**.

---

## 8. Suggested Integration Points Across the Roadmap

| Feature Group | Primary Module Dependencies | Recommended Integration Timing |
|---|---|---|
| **Visual PDF Templates & Data Import Wizard** | Master Data (`13`), Accounting (`29`), AR (`30`), AP (`31`), Docs (`14`) | During / right after Financial Core (**Phases 32–35**) |
| **Pay-Now Links, Courier COD & WhatsApp Dunning** | AR (`30`), Banking (`32`), Notifications (`18`), Logistics (`44`) | Alongside **Phase 32** (Banking) & **Phase 44** (Logistics) |
| **Hosted Storefront Studio, Custom Domains & Promos** | Sales (`25`), Inventory (`21`), POS (`26`), E-Commerce (`54`) | **Phase 54** (or dedicated Storefront Sprint) |
| **B2B Customer & Supplier Self-Service Portals** | Auth (`07`), RBAC (`09`), Purchasing (`23`), Sales (`25`), AR (`30`), AP (`31`) | Post-Finance Core (**Phases 35+** / alongside **Phase 54**) |
| **SaaS Operator Control Plane & Subscription Billing** | Tenancy (`08`), Config/Flags (`15`), AR (`30`), Jobs (`19`) | Prior to commercial multi-tenant launch (**Phases 83–86**) |
