# ADR-018: Permission-Aware Universal Search, Favorites, Recents & Command Center Governance

* **Status:** Approved by Specification (`docs/PHASES.md` Phase 20, `docs/03-ARCHITECTURE.md` Sec 21, `docs/06-UI-UX-SPECIFICATION.md` Sec 16–18 & 62–63, `docs/10-MULTI-TENANCY.md` Sec 35, 68–69 & 96, `docs/13-DATA-MODEL.md` Sec 99 & 153, `docs/14-API-SPECIFICATION.md` Sec 55, 84–85 & 141, `docs/26-USER-ROLES-PERMISSIONS-SPECIFICATION.md` Sec 77–78, 154–157 & 253, `docs/features/25-FEATURE-SPECIFICATION.md` Sec 10–14)
* **Date:** December 2026
* **Phase:** Phase 20 — Universal Search, Favorites, Recents & Command Palette

## Context
As the platform prepares for Part III Core Business Modules (Inventory, Accounting, Purchasing, Sales, HR), operators need fast cross-module discovery (`Ctrl+K` Command Palette, `/search` global workspace, autocomplete suggestions, faceted filtering), pinned favorites, and recently accessed items — **without ever turning search into a cross-tenant or horizontal/vertical privilege escalation side channel**.

## Options Considered
* **Option A: PostgreSQL-Authoritative Search Index (`pg_trgm` + `tsvector`) + Pluggable Search Adapter (`server/src/modules/search/`)**, featuring `FORCE ROW LEVEL SECURITY` projections, synchronous in-transaction synchronization + Phase 19 background-job rebuild/recovery, post-authorization facet/count computation, and live permission re-evaluation on search results, autocomplete, command actions, favorites, and recent items.
* **Option B: Standalone unauthenticated client-side aggregation or external un-scoped search cluster as sole store.** Rejected by `docs/03-ARCHITECTURE.md` Sec 21, `docs/14-API-SPECIFICATION.md` Sec 85, and `docs/26-USER-ROLES-PERMISSIONS-SPECIFICATION.md` Sec 77–78 because querying external un-isolated stores risks tenant/permission skew, stale count leaks, and side-channel record existence disclosure (`"Confidential Payroll"` count/autocomplete leaks).

## Decision
**Adopt Option A:**
1. **Authoritative PostgreSQL Search Schema & Pluggable External Adapter Port (`docs/03` Sec 21):**
   * Enable `pg_trgm` cleanly alongside `pgcrypto` in migration `0014`.
   * Store sanitized, non-confidential searchable projections (`search_index_entries`), index checkpoint/failure state (`search_index_checkpoints`), per-user pinned favorites (`user_favorites`), and per-user recent items/queries (`user_recent_items`) strictly under `FORCE ROW LEVEL SECURITY` (`organization_id = app.current_organization_id()`).
   * Support optional `options.searchAdapter` (matching our pluggable queue/notification adapter pattern) while keeping PostgreSQL authoritative.
2. **Strict Non-Bypass Security & Zero Side-Channel Leaks (`docs/26` Sec 77–78 & 154–157; `docs/14` Sec 85):**
   * Every indexed projection records `required_permission`, `company_id`, `branch_id`, `sensitivity_level`, and safe `action_url` (internal route only).
   * Sensitive fields (`standard_cost`, internal tokens, secrets) are **excluded** from `searchable_text` and `metadata`; restricted or quarantined documents require `documents.admin.manage`.
   * Candidate matches are filtered strictly through live `evaluateAuthorization` (evaluating RBAC, explicit DENY overrides, company/branch ABAC scopes, and temporal grants) **before** computing result slices, facets, autocomplete suggestions, or total counts so unauthorized records never leak via snippets, counts, or suggestions.
   * `user_recent_items` filters out any entries whose current access has been revoked; `user_favorites` re-verifies access and safely marks revoked targets as `accessRevoked: true` with masked labels without exposing underlying record details.
   * Command Center quick actions filter strictly by the caller's live permissions and active organization context.
3. **Create / Update / Archive / Delete Consistency & Background Job Recovery (`docs/PHASES.md` Phase 20):**
   * Entity mutations in Master Data, Documents, and Workflows synchronize `search_index_entries` atomically inside their own PostgreSQL transactions (`syncEntityInTx` / `removeEntityInTx`) and emit `domain_outbox_events`.
   * Phase 19 background jobs (`search.index.sync`, `search.index.rebuild`) provide full tenant index rebuild, orphan purging, incremental outbox reconciliation, and explicit checkpoint failure visibility (`search_index_checkpoints`).

## Consequences
* Search results, counts, autocomplete suggestions, command actions, favorites, and recents stay tenant-isolated and fail-closed on role revocations, soft-archives, and purges.
* Future Part III business entities (Inventory Movements, Invoices, Purchase Orders, Employees) plug cleanly into the exact same projection/outbox/job contract.
