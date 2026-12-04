# ADR-013: Configuration Precedence Hierarchy, Module Dependency Graph, Feature Flags & Atomic Numbering

* **Status:** Approved by Specification (`docs/PHASES.md` Phase 15, `docs/11-CUSTOMIZATION-ENGINE.md` Sec 3–4, 16–22, 54, 95–100, 134–136, `docs/13-DATA-MODEL.md` Sec 23 & 109–112, `docs/modules/23-MODULES-SPECIFICATION.md` Sec 48–49 & 64–68, `docs/26-USER-ROLES-PERMISSIONS-SPECIFICATION.md`, `docs/PRD/Master_ERP_Web_Platform_PRD_100plus_pages.md` Sec 71–73)
* **Date:** December 2026
* **Phase:** Phase 15 — Configuration and Feature/Module Registry

## Context
As the ERP platform transitions from core infrastructure (Phases 00–14) into configurable business capabilities (Phases 16–86), organizations, companies, branches, roles, and users need structured customization for operational parameters, module activation, gradual feature rollout, and document numbering without hardcoding tenant logic or permitting unsafe overrides that disable security, auditing, or accounting/inventory invariants.

## Options Considered
* **Option A: Governed Scoped Registry (`server/src/modules/configuration/`)** backed by normalized PostgreSQL tables (`0009`) enforcing `FORCE ROW LEVEL SECURITY`, explicit scope inheritance precedence, pre-activation validation, non-bypassable security/integrity invariants, DAG-verified module dependencies, versioned revision rollback, and `FOR UPDATE` atomic numbering series.
* **Option B: Unvalidated flat JSON blobs inside `organizations.settings`.** Rejected by `docs/11-CUSTOMIZATION-ENGINE.md` Sec 18–22 and `docs/PHASES.md` Phase 15 because untyped blobs lack deterministic inheritance inspection, dependency checks, lock enforcement, and per-change rollback.

## Decision
**Adopt Option A:**
1. **Deterministic Scope Inheritance (`docs/11` Sec 95, `docs/13` Sec 109–110):**
   * Scoped settings resolve strictly from narrowest applicable scope back to platform baseline: `USER` -> `ROLE` -> `BRANCH` -> `COMPANY` -> `ORGANIZATION` -> `PLATFORM` definition default.
   * Every configuration key registers an explicit `value_type` (`BOOLEAN`, `INTEGER`, `DECIMAL`, `STRING`, `ENUM`, `JSON`), schema constraints (`min`, `max`, `enumValues`, `pattern`), and `allowed_scopes` whitelist (`ORGANIZATION`, `COMPANY`, `BRANCH`, `ROLE`, `USER`). Attempts to set an unsupported scope or malformed type fail validation pre-commit (`400` / `422`).
2. **Non-Bypassable Security & Data Integrity Invariants (`docs/PHASES.md` Phase 15, `docs/11` Sec 97–100):**
   * Parameters marked `is_security_critical` or bound to core invariants (e.g., RBAC fail-closed enforcement, audit immutability, multi-tenant RLS isolation, MFA/session enforcement, closed-period lock protections) cannot be disabled, weakened, or overridden below allowed secure bounds at any tenant, branch, role, or user scope (`422 BUSINESS_RULE_VIOLATION`).
   * Locked configurations (`is_locked = TRUE` once operational activity exists) reject direct edits with clear diagnostic explanation unless unlocked cleanly by authorized governance.
3. **Configuration Versioning, History & Safe Recovery (`docs/11` Sec 16–18):**
   * Every mutation appends an immutable entry in `configuration_revisions` capturing `version_number`, `previous_value`, `new_value`, `change_reason`, and `actor_user_id`, and supports optimistic-locked updates (`If-Match`), dry-run validation (`validate`), and explicit single-click rollback (`POST /configuration/entries/:id/rollback`) emitting `recordAuditEvent` and `TenantOutboxRunner` events.
4. **Module Enablement & Dependency Graph (`docs/11` Sec 21–22, `docs/modules/23` Sec 64–66, PRD Sec 71):**
   * Tenant module states (`ENABLED` / `DISABLED`) validate against the canonical dependency graph: activating a module with disabled prerequisites (e.g. `POS` without `SALES`, `INVENTORY`, and `MASTER_DATA`) fails closed; disabling a module required by active enabled dependents fails closed; disabling preserves existing historical data (`status = 'DISABLED'`, never destructive delete).
5. **Scoped Feature Flags & Atomic Numbering (`docs/13` Sec 23 & 111, `docs/11` Sec 54):**
   * Feature flags support scoped overrides (`ORGANIZATION`, `COMPANY`, `BRANCH`, `ROLE`, `USER`) plus deterministic percentage rollout bucketing, strictly layered beneath RBAC permissions (flags never grant unauthorized access).
   * Configurable `numbering_series` enforce unique formatted numbers (`{prefix}{YYYY?}{padded_seq}{suffix}`) via row-level `SELECT ... FOR UPDATE` atomic counter allocation scoped cleanly to `(organization_id, company_id, branch_id, document_type, fiscal_year)`.

## Consequences
* Administrators gain full visibility via the **Configuration Inspector** into why a setting holds its effective value and from which tier it was inherited.
* Future verticals (Phases 16–55) integrate clean `isModuleEnabled`, `isFeatureEnabled`, `getEffectiveConfig`, and `allocateNextNumber` helpers from the `server/src/modules/configuration` public facade without reimplementing tenant settings or risking sequence collisions.
