# ADR-017: Background Jobs, Durable Queues, Service Identities, Cancellation & Exactly-Once Effect Governance

* **Status:** Approved by Specification (`docs/PHASES.md` Phase 19, `docs/03-ARCHITECTURE.md` Sec 19–20, `docs/04-TECH-STACK.md` Sec 22, `docs/10-MULTI-TENANCY.md` Sec 39, 71–73, 117–120, 135, 138, 140, `docs/14-API-SPECIFICATION.md` Sec 76–77, `docs/21-DEPLOYMENT-DEVOPS.md` Sec 73 & 129–130, `docs/26-USER-ROLES-PERMISSIONS-SPECIFICATION.md` Sec 144–148)
* **Date:** December 2026
* **Phase:** Phase 19 — Background Jobs & Reliable Asynchronous Work

## Context
Long-running ERP workloads — notification dispatching, workflow escalation scans, large dataset exports, bulk document retention checks, webhook integrations, accounting/inventory consistency sweeps, and recurring schedules — must run asynchronously without blocking HTTP request threads, losing work on process restart, crossing tenant boundaries, elevating privileges, or double-posting stock, money, or business side effects when retried.

## Options Considered
* **Option A: PostgreSQL-Authoritative Background Job Engine (`server/src/modules/jobs/`) + Pluggable Queue Transport Adapter (`options.jobQueueAdapter`)** backed by migration `0013` (`FORCE ROW LEVEL SECURITY` across jobs, schedules, attempts, append-only side-effect ledger, and dead-letter queue), explicit controlled service identities vs. requester-scoped permission re-evaluation, declarative worker handler registration, lease-expiry recovery, cancellation signaling, exponential backoff retries, and deterministic idempotency keys + `background_job_effects` guarantees.
* **Option B: Pure in-memory `setTimeout` / Redis-only BullMQ state without PostgreSQL job & effect persistence.** Rejected cleanly by `docs/04-TECH-STACK.md` Sec 22 (`Redis must never become the only storage location for critical business data`), `docs/10-MULTI-TENANCY.md` Sec 117 & 138, and `docs/PHASES.md` Phase 19 because Redis-only state loses auditability, bypasses PostgreSQL `FORCE ROW LEVEL SECURITY`, and cannot prove atomic idempotency alongside domain data changes.

## Decision
**Adopt Option A:**
1. **Authoritative PostgreSQL Durability & Optional Queue Adapter (`docs/04` Sec 22):**
   * All jobs, recurring schedules, execution attempt logs, dead-letter triage states, and applied effect records live in PostgreSQL (`0013_init_background_jobs.sql`) under `FORCE ROW LEVEL SECURITY`.
   * A clean `QueueAdapter` port (`PostgresQueueAdapter` built in using `FOR UPDATE SKIP LOCKED`; optional external Redis/BullMQ dispatcher injected via `options.jobQueueAdapter` when configured) dispatches queued work without making external brokers a single source of truth.
2. **Tenant Context Propagation & Controlled Worker Identities (`docs/10` Sec 39, 117; `docs/26` Sec 144–148):**
   * Every job binds server-verified `organization_id`, optional `company_id` / `branch_id` (enforced via composite FKs), `requested_by_user_id`, `correlation_id`, `service_identity`, `execution_identity_mode`, and `required_permission`.
   * Workers validate `organizations.status = 'ACTIVE'` before running any handler inside `withTenantTransaction`.
   * Background workers NEVER run as unrestricted organization owners/admins:
     * `SCOPED_SERVICE_IDENTITY` runs under a minimal named identity (`NOTIFICATION_WORKER`, `WORKFLOW_WORKER`, `DOCUMENT_WORKER`, `INTEGRATION_WORKER`, `SYNC_WORKER`, `MAINTENANCE_WORKER`) after verifying enqueue authorization and active membership if user-initiated.
     * `REQUESTER_SCOPED` (used for exports/reports and user-triggered domain tasks) re-verifies `organization_memberships.status = 'ACTIVE'` AND `evaluateAuthorization` (`required_permission` + `companyId`/`branchId` scope) at execution time so revoked users cannot access sensitive data via previously queued jobs.
3. **At-Most-Once Business Effects Across Crashes & Retries (`docs/PHASES.md` Phase 19 & `docs/00` Sec 111):**
   * Enqueue requests validate `idempotencyKey` with `computeRequestHash`: identical retries return the existing job (`replayed: true`), while payload mismatches fail with `409 ConflictError`.
   * Execution handlers guard stock, ledger, billing, or external side effects using `ctx.recordEffectOnce(effectKey, ...)` backed by `background_job_effects` (`UNIQUE (organization_id, effect_key)`, append-only trigger `app.prevent_immutable_mutation()`). Partial mid-flight failures and manual dead-letter replays skip already-recorded effects deterministically without double-posting.
4. **Lifecycle States, Asynchronous `202 Accepted`, Cancellation, Leases & Dead-Letter Queue (`docs/14` Sec 76–77 & `docs/21` Sec 73):**
   * `POST /api/v1/jobs` responds with HTTP **`202 Accepted`** returning canonical `{ jobId, status: 'queued', ... }` plus full job metadata; `GET /api/v1/jobs/:id` exposes normalized status (`queued`, `running`, `completed`, `failed`, `cancelled`, plus `retry_scheduled`/`dead_letter`), progress percentage, attempt logs, applied effects, and dead-letter info.
   * Cooperative cancellation immediately marks `QUEUED`/`RETRY_SCHEDULED` jobs as `CANCELLED` and sets `cancel_requested = TRUE` for `RUNNING` jobs so handlers stop cleanly before applying further effects.
   * Stale worker leases (`lock_expires_at < NOW()`) automatically recover into backoff retry or `DEAD_LETTER`. Failed permanent/exhausted jobs enter `background_job_dead_letters` (`OPEN`, `REQUEUED`, `RESOLVED`, `DISCARDED`) with admin inspection and replay APIs.
5. **Cross-Module Integration & Operational Visibility (`docs/03` Sec 19 & `docs/21` Sec 73):**
   * Built-in handlers bridge `notifications`, `workflow`, `documents`, export/report generation, integration sync, consistency sweeps, and `domain_outbox_events` (`promoteOutboxEvents`) cleanly via public module facades.
   * `GET /api/v1/jobs/metrics` reports queue depth, oldest queued job age, retry count, failed count, dead-letter count, throughput, and worker utilization.

## Consequences
* Every long-running ERP operation (Phase 20 search indexing, Phase 21 inventory transactions, Phase 22+ posting/imports/exports/reporting) inherits tenant-safe, idempotent async execution, scheduling, cancellation, dead-letter replay, and queue observability out of the box.
