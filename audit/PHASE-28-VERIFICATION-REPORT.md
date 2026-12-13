# Phase 28 Verification Report — Customer Relationship Management (CRM)

**Date:** 2026-12-14  
**Status:** VERIFIED (All Phase 28 Deliverables & Full Verification Gates Passed on `main`)  
**Primary ADR:** [ADR-026-customer-relationship-management.md](./adr/ADR-026-customer-relationship-management.md)  
**Phase Gate Script:** [test_phase_28.js](./verification/test_phase_28.js)

---

## 1. Executive Summary

Phase 28 establishes **Customer Relationship Management (CRM)** integrated directly with Master Data (`customers`), Sales Orders (`sales`), Search (`search`), and RBAC:
- **Duplicate-Safe Leads & Customer Conversion:** Captures inbound/outbound leads (`crm_leads`), checks normalized email/phone/company duplicates against active shared `customers` and open leads before creation, and converts qualified leads either by linking cleanly to an existing customer identity (`LINK_EXISTING`) or creating one shared Master Data customer (`CREATE_SHARED_CUSTOMER`) via `masterDataService.createCustomer()` — preventing duplicate customer records.
- **Contacts & Consent Governance:** Tracks multi-contact records (`crm_contacts`) with explicit `consent_email`, `consent_sms`, `do_not_contact`, and `consent_updated_at`. Outbound outreach (`CALL`/`EMAIL`/`FOLLOW_UP`) and `CAMPAIGN` segment enrollment fail-closed unless consent exists or `crm.privacy.override` is granted.
- **Opportunities Pipeline & Distinct Ownership Transfer (`crm.opportunity.assign`):** Supports weighted pipeline stages (`QUALIFICATION` → `PROPOSAL` → `NEGOTIATION` → `WON` / `LOST`), enforces explicit loss reasons, enforces distinct `crm.opportunity.assign` permission for lead/opportunity ownership transfers (separate from `crm.opportunity.manage`), and converts qualified opportunities directly into Phase 25 Sales Quotations (`POST /crm/opportunities/:id/convert-to-quote`).
- **Activities, Segmentation, Customer 360 & Immutable Auditability:** Logs calls, meetings, follow-ups, customer segmentation, Customer 360 timelines (`contacts`, `opportunities`, `activities`, `sales_orders`), append-only audit logs (`crm_audit_events` + `trg_crm_audit_events_immutable`), and `/crm` App Router UI.

---

## 2. Implemented Scope & Key Artifacts

- **ADR & Migration:** [ADR-026](./adr/ADR-026-customer-relationship-management.md), [0022_init_crm.sql](../database/migrations/0022_init_crm.sql), [0022_init_crm.down.sql](../database/migrations/0022_init_crm.down.sql) (`12` permissions, `8` `FORCE ROW LEVEL SECURITY` tables).
- **Shared Contracts:** [permissions.js](../shared/constants/permissions.js), [crmLeadContactSchemas.js](../shared/contracts/crmLeadContactSchemas.js), [crmOpportunityActivitySchemas.js](../shared/contracts/crmOpportunityActivitySchemas.js), [shared/index.js](../shared/index.js).
- **Backend (`server/src/modules/crm/`):** Domain (`duplicateMatcher.js`, `pipelineEngine.js`, `consentEngine.js`, `activityEngine.js`), Repositories (`crmCommon`, `leadContact`, `opportunity`, `activitySegment`), Services (`crmSupport`, `leadContact.service`, `opportunityActivity.service`, `crm.service`), API Routes (`leadContact.routes`, `opportunityActivity.routes`, `crm.routes`), mounted in [app.js](../server/src/app.js), documented in [openapi.js](../server/src/api/documentation/openapi.js), and registered in [projection.js](../server/src/modules/search/domain/projection.js).
- **Frontend (`/crm`):** [crmService.js](../client/src/services/crmService.js), [routes.config.js](../client/src/config/routes.config.js), [navigation.config.js](../client/src/config/navigation.config.js), [breadcrumbs.js](../client/src/navigation/breadcrumbs.js), [crm.module.css](../client/src/app/crm/crm.module.css), [LeadsContactsTab.jsx](../client/src/app/crm/LeadsContactsTab.jsx), [OpportunitiesActivitiesTab.jsx](../client/src/app/crm/OpportunitiesActivitiesTab.jsx), [crm/page.jsx](../client/src/app/crm/page.jsx).
- **Verification Suites:** [crmEngine.test.js](../tests/unit/server/crmEngine.test.js), [crmLifecycle.test.js](../tests/integration/crm/crmLifecycle.test.js), [test_phase_28.js](./verification/test_phase_28.js) (`29/29` checks passed).
