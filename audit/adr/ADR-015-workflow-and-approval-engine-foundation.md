# ADR-015: Workflow and Approval Engine Foundation, Maker-Checker & Safe Versioning

* **Status:** Approved by Specification (`docs/PHASES.md` Phase 17, `docs/12-WORKFLOW-APPROVAL-ENGINE.md`, `docs/13-DATA-MODEL.md` Sec 81, `docs/modules/23-MODULES-SPECIFICATION.md` Sec 41 & 58, `docs/26-USER-ROLES-PERMISSIONS-SPECIFICATION.md` Sec 45–52, 132–133, 184–186, 194 & 263, `docs/PRD/Master_ERP_Web_Platform_PRD_100plus_pages.md` Sec 35)
* **Date:** December 2026
* **Phase:** Phase 17 — Workflow and Approval Engine Foundation

## Context
Transactional ERP modules (Finance, Procurement, Sales, Inventory, HR, Manufacturing, Documents) require configurable multi-stage orchestration, sequential/parallel/quorum approvals, threshold-based routing, time-bounded delegation, SLA escalation, and strict maker-checker / segregation-of-duties (SoD) controls before business actions are finalized. Crucially, direct API mutation must never bypass approval checkpoints, in-progress instances must not break when administrators publish updated workflow definitions, and declarative rule conditions must never execute arbitrary JavaScript or SQL.

## Options Considered
* **Option A: Governed Versioned State-Machine & Approval Engine (`server/src/modules/workflow/`)** backed by PostgreSQL migration `0011` with `FORCE ROW LEVEL SECURITY`, version-pinned `workflow_instances`, declarative AST-free JSON condition trees, row-locked idempotent approval checkpoints, immutable `workflow_history_events`, and a stable public facade (`server/src/modules/workflow/index.js`).
* **Option B: Embedding ad-hoc status columns & inline `eval`-style script hooks directly inside each transactional module.** Rejected cleanly by `docs/PHASES.md` Phase 17 and `docs/12-WORKFLOW-APPROVAL-ENGINE.md` Sec 4, 12–13, and 17 because it fragments authorization controls, risks API bypasses, breaks live processes on rule edits, and introduces code-injection exposure.

## Decision
**Adopt Option A:**
1. **Workflow vs. Approval Separation & Non-Bypass Control (`docs/12` Sec 4 & 20, `docs/PHASES.md` Exit Criteria):**
   * Workflow orchestration (`states`, `transitions`, `conditions`, `actions`) and approval checkpoints (`SINGLE`, `SEQUENTIAL`, `PARALLEL`, `CONDITIONAL`, `QUORUM`, `MAJORITY`) remain distinct, complementary controls.
   * Passing an approval neither substitutes for RBAC/ABAC permissions (`workflow.*` + target domain permission) nor bypasses domain validation. Protected transitions (`assertRecordTransitionAuthorized` / `executeProtectedRecordAction`) enforce `workflow_instance` state, satisfied approvals, and domain guards atomically inside PostgreSQL transactions so direct API calls attempting to post/approve protected records without completed approval fail closed (`422` / `403`).
2. **Immutable Definition Versions & Active-Instance Isolation (`docs/12` Sec 8–13 & `docs/26` Sec 263):**
   * `workflow_definitions` maintains stable identity (`workflow_key`, `entity_type`) while `workflow_versions` stores immutable snapshots (`states`, `transitions`, `approval_rules`, `sla_policy`).
   * Starting a `workflow_instance` binds it permanently to the active `workflow_version_id`. Publishing newer versions routes new records onto `v(n+1)` without altering active running instances unless an authorized administrator runs an explicit compatibility-checked migration (`workflow.instances.migrate`) producing full audit evidence.
3. **Zero-Code-Execution Declarative Condition Engine (`docs/12` Sec 15–17):**
   * Conditions accept structured JSON predicates (`AND`, `OR`, `NOT`, `=`, `!=`, `>`, `<`, `>=`, `<=`, `IN`, `NOT_IN`, `CONTAINS`, `NOT_CONTAINS`, `STARTS_WITH`, `ENDS_WITH`, `IS_NULL`, `IS_NOT_NULL`, `BETWEEN`) evaluated over trusted record attributes and `customFields.*`, rejecting prototype-pollution keys (`__proto__`, `constructor`, `prototype`) and executable script constructs without ever using `eval` or `Function`.
4. **Maker-Checker, SoD, Approval Authority Limits & Multi-Currency Thresholds (`docs/12` Sec 33–43, `docs/26` Sec 45–50):**
   * `enforce_maker_checker = TRUE` prevents the initiator/requester/creator (or same user across independent approval levels when `allow_duplicate_approver = FALSE`) from self-approving, while checking both RBAC permission and configurable `approval_authority_limits` (scoped by company/branch/department/currency/amount).
   * Multi-currency thresholds normalize source amounts via explicit tenant exchange rates when provided/configured and record source currency, rate, and normalized comparison amount for auditability.
5. **Time-Bounded Delegation, Escalation, Concurrency & Idempotency (`docs/12` Sec 44–55, 69–72, 116):**
   * `approval_delegations` supports time-bounded substitution (`starts_at`..`ends_at`, scope/entity/amount bounds) while forbidding delegates from elevating beyond delegator authority or bypassing maker-checker on their own requests.
   * SLA deadlines (`due_at`), `processDueEscalations()` sweeps, rejection/return/resubmission (`cycle_number`), withdrawal, cancellation, and restricted emergency override (`workflow.approvals.override`) operate with `SELECT ... FOR UPDATE` row locking and optional/required `Idempotency-Key` support (`executeIdempotent`) so concurrent retries cannot create duplicate approvals.
6. **Immutable History, Audit Trail & Notification Outbox Integration (`docs/12` Sec 99–118):**
   * Every workflow/approval action appends immutably to `workflow_history_events` (`SELECT`/`INSERT` only for runtime role), writes `recordAuditEvent`, records `workflow_action_executions` idempotently, and enqueues typed domain events via `TenantOutboxRunner` for downstream Phase 18 Notifications and transactional modules.

## Consequences
* ERP transaction modules integrate with a single auditable approval gate via `server/src/modules/workflow/index.js` without reimplementing state machines or threshold logic.
* Direct API bypass attempts, duplicate approval race conditions, unauthorized delegations, and breaking live-workflow mutations are prevented fail-closed at both domain and PostgreSQL RLS layers.
