# ADR-026: Phase 28 — Customer Relationship Management (CRM)

- **Status:** Accepted
- **Date:** 2026-12-14
- **Authority:** `docs/PHASES.md` (Phase 28), `docs/modules/23-MODULES-SPECIFICATION.md` (Section 12), `docs/26-USER-ROLES-PERMISSIONS-SPECIFICATION.md` (Section 109)

## Context
Phase 28 introduces Customer Relationship Management (CRM) on top of the Phase 13 shared Master Data (`customers`) and Phase 25 Sales Order & Fulfillment (`sales`) modules. CRM must track leads, prospects, contacts, opportunities, activities, customer communication history, segmentation, and marketing/privacy consent without duplicating customer master identities.

## Decisions
1. **Shared Customer Identity & Duplicate Prevention:**
   - CRM never maintains a separate duplicate customer ledger. Shared customer accounts always live in `customers` (`0007_init_master_data_foundation.sql`).
   - Before creating or converting a lead, duplicate-matching checks normalized email, normalized phone digits, and company/customer names against active `customers` and open `crm_leads`.
   - Converting a lead either links to a matched/selected existing `customers.id` or delegates cleanly to `masterDataService.createCustomer()` once.
2. **Distinct Ownership Transfer Governance (`crm.opportunity.assign`):**
   - Per Section 109 of `26-USER-ROLES-PERMISSIONS-SPECIFICATION.md`, reassigning lead or opportunity ownership requires `crm.opportunity.assign` rather than plain edit permission (`crm.opportunity.manage` / `crm.lead.manage`).
3. **Consent & Do-Not-Contact Enforcement:**
   - `crm_leads` and `crm_contacts` track explicit `consent_email`, `consent_sms`, `do_not_contact`, and `consent_updated_at`. Commercial outbound email/SMS outreach activities and campaign segment enrollment validate opt-in consent and `do_not_contact` flags fail-closed.
4. **Traceable Sales Handoff:**
   - Qualified opportunities convert into Phase 25 Sales Quotations via `salesService.createQuotation()` and persist `sales_quotation_id` for end-to-end CRM-to-Cash traceability.
5. **Defense-in-Depth Security:**
   - All 8 CRM tables enforce `FORCE ROW LEVEL SECURITY` scoped by `organization_id = app.current_organization_id()`.
   - `crm_audit_events` is strictly append-only via both role privileges and PostgreSQL trigger `app.enforce_crm_event_immutability()`.
