# Phase 19 Verification Report — Background Jobs & Reliable Asynchronous Work

**Date:** 2026-12-07
**Status:** VERIFIED (All Phase 19 Deliverables & CI Gates Passed)
**Primary ADR:** [ADR-017-background-jobs-and-reliable-async-work.md](./adr/ADR-017-background-jobs-and-reliable-async-work.md)
**Phase Gate Script:** [test_phase_19.js](./verification/test_phase_19.js)

---

## 1. Executive Summary

Phase 19 delivers the **Background Jobs & Reliable Asynchronous Work Engine** across durable PostgreSQL persistence, tenant-isolated job orchestration, least-privilege worker identities, two-layer idempotency (enqueue request deduplication + append-only business side-effect ledger), lease recovery, cooperative cancellation, dead-letter queue replay, recurring schedules, OpenAPI documentation, and the **Background Jobs Console (`/jobs`)** frontend UI.

All code, SQL migrations (`0001`–`0013`), unit suites, live PostgreSQL non-bypass/RLS/idempotency integration tests, production Next.js build checks, and dependency vulnerability audits passed on commit `264d008` prior to finalizing this verification report.

---

## 2. Implemented Scope & Key Artifacts

### 2.1 Architecture & Database Persistence
- **ADR-017 (`41f36db`):** [ADR-017-background-jobs-and-reliable-async-work.md](./adr/ADR-017-background-jobs-and-reliable-async-work.md) establishes PostgreSQL durability as the authoritative job state (`POSTGRES_DURABLE` with optional external broker hook), least-privilege service identities vs. requester-scoped authorization re-evaluation, atomic business side-effect deduplication (`background_job_effects`), lease recovery, cancellation, and dead-letter governance.
- **SQL Migration (`91aced8`, `59a6d3c`):** [0013_init_background_jobs.sql](../database/migrations/0013_init_background_jobs.sql) and [0013_init_background_jobs.down.sql](../database/migrations/0013_init_background_jobs.down.sql) add **5 `FORCE ROW LEVEL SECURITY` tables**:
  - `background_job_schedules`
  - `background_jobs`
  - `background_job_attempts`
  - `background_job_effects` (append-only `trg_background_job_effects_immutable` + `UNIQUE (organization_id, effect_key)`)
  - `background_job_dead_letters`
- Seeds **5 background job permissions** (`jobs.queue.view`, `jobs.queue.enqueue`, `jobs.schedules.manage`, `jobs.worker.execute`, `jobs.deadletter.manage`) with system role backfills (`OWNER`, `ORG_ADMIN`, `FINANCE_MANAGER`, `INVENTORY_OPERATOR`, `VIEWER`).

### 2.2 Shared Permissions & Validation Contracts
- [permissions.js](../shared/constants/permissions.js) (`911ebf0`): Exported all 5 `JOBS_*` permission constants and default role mappings.
- [jobSchemas.js](../shared/contracts/jobSchemas.js) & [index.js](../shared/index.js) (`cf1515d`, `1af0b2a`, `af5234c`): Added `JOB_QUEUES`, `JOB_STATUSES`, `JOB_API_STATUS_MAP`, `JOB_SERVICE_IDENTITIES`, and Zod schemas for enqueue, cancellation, dead-letter triage, worker execution, and recurring schedules.

### 2.3 Backend Background Jobs Engine (`server/src/modules/jobs/`)
- **Lifecycle, Backoff & Scheduler Domain ([engine.js](../server/src/modules/jobs/domain/engine.js)):** `normalizeJobApiStatus`, `classifyJobFailure`, `computeRetryDelayMs`, `computeJobFailureTransition`, deterministic interval & zero-`eval` 5-field UTC cron evaluation (`computeNextScheduleRun`), `buildScheduleSlotIdempotencyKey`, and `mapOutboxEventToJobSpec`.
- **Workload Registry ([registry.js](../server/src/modules/jobs/domain/registry.js)):** `createJobRegistry` binding workloads (`notifications.outbox.dispatch`, `notifications.deliveries.process`, `workflow.escalations.process`, `exports.dataset.generate`, `documents.retention.audit`, `integrations.webhook.sync`, `consistency.ledger.check`) plus pluggable `customHandlers` to least-privilege service identities and `SCOPED_SERVICE_IDENTITY` / `REQUESTER_SCOPED` execution modes.
- **Queue Adapter, Repository & Orchestration Service ([queueAdapter.js](../server/src/modules/jobs/infrastructure/queue/queueAdapter.js), [job.repository.js](../server/src/modules/jobs/infrastructure/repositories/job.repository.js), [job.service.js](../server/src/modules/jobs/application/job.service.js)):**
  - `FOR UPDATE SKIP LOCKED` job claim and due schedule trigger resolution inside `withTenantTransaction`.
  - Expired worker lease recovery (`listExpiredRunningJobs`, `closeOpenAttemptsAsTimedOut`).
  - Live `evaluateAuthorization` re-evaluation for `REQUESTER_SCOPED` workloads and active organization/membership enforcement before execution.
  - Per-job timeout budget, `isCancellationRequested`, `updateProgress`, `recordEffectOnce`, and `commitEffectOnce`.
- **Routes & OpenAPI ([job.routes.js](../server/src/modules/jobs/api/job.routes.js), [app.js](../server/src/app.js), [openapi.js](../server/src/api/documentation/openapi.js)):** Registered HTTP `202 Accepted` `POST /jobs`, `GET /jobs`, `GET /jobs/metrics`, `GET /jobs/registry`, `GET /jobs/:id`, `POST /jobs/:id/cancel`, `POST /jobs/:id/retry`, `GET /jobs/dead-letters`, `POST /jobs/dead-letters/:id/resolve`, `POST /jobs/worker/process`, and `/job-schedules*`.

### 2.4 Frontend Background Jobs Console UI
- [jobService.js](../client/src/services/jobService.js) & [index.js](../client/src/services/index.js): API client wrappers for job metrics, registry, enqueue, status inspection, cancellation, retries, schedules, dead-letter triage, and worker runs.
- [routes.config.js](../client/src/config/routes.config.js), [navigation.config.js](../client/src/config/navigation.config.js), [breadcrumbs.js](../client/src/navigation/breadcrumbs.js): Registered `/jobs` under Administration navigation (`jobs.queue.view`).
- [page.jsx](../client/src/app/jobs/page.jsx) & [jobs.module.css](../client/src/app/jobs/jobs.module.css): Four-tab Background Jobs Console (**Jobs Queue**, **Schedules**, **Dead-Letter Queue**, **Worker Registry**) with queue health metrics, detail inspection modal (attempt history + applied effect ledger), enqueue modal, schedule creation modal, and operational worker controls.

---

## 3. Verification & Test Evidence (Verified on Commit `264d008`)

| Verification Check | Result | Scope & Observed Output |
| :--- | :--- | :--- |
| `npm run verify:full` (`task-3515`) | **PASSED** (exit `0`) | Full repository CI gate on commit `264d008` |
| `policy:check` | **PASSED** | `430` files scanned (JS-only, No-Tailwind, module boundaries, secrets) |
| `migrations:check` | **PASSED** | `13` sequential SQL migrations verified (`0001`–`0013` applied in dev & test DBs) |
| `eslint .` & `prettier --check .` | **PASSED** | `0` errors, `0` warnings |
| Unit Tests (`tests/unit`) | **PASSED** | `19 / 19` files, `75 / 75` tests passed (`7.80s`), including `tests/unit/server/backgroundJobsEngine.test.js` (`4 / 4`) |
| Full Vitest Suite (Unit + API + Live PG Integration) | **PASSED** | `34 / 34` files, `104 / 104` tests passed (`38.61s`), including `tests/integration/jobs/backgroundJobsEngine.test.js` (`1 / 1` live PG suite) |
| Phase Verification Suites (`test:phases`) | **PASSED** | `20 / 20` suites (`test_phase_0.js`..`test_phase_19.js`); `test_phase_19.js` `24 / 24` passed (`0` failed) |
| Production Client Build (`next build`) | **PASSED** | `25` routes generated including `/jobs` |
| Dependency Security Audit (`npm audit --audit-level=high`) | **PASSED** | `0` high/critical vulnerabilities |

### 3.1 Live PostgreSQL Non-Bypass, Retry & Idempotency Proof
`tests/integration/jobs/backgroundJobsEngine.test.js` verified against live PostgreSQL with `FORCE ROW LEVEL SECURITY`:
- Cross-tenant payload injection blocked fail-closed (`403 Forbidden`).
- `POST /api/v1/jobs` returned `202 Accepted` (`status: 'queued'`), replayed identical idempotent retries without duplicate rows, and rejected conflicting idempotency reuse with `409 Conflict`.
- Transient post-commit step failure retried cleanly on Attempt #2 without double-posting committed `stock.move:*` ledger effects (`committedStockPostings` stayed `1`, guaranteed across retries, duplicate job triggers, and dead-letter manual replays via `background_job_effects`).
- Role revocation prior to execution caused requester-scoped `reports.export.custom` job to fail authorization (`AUTHORIZATION` -> `DEAD_LETTER`) with zero unauthorized execution.
- Cancelled queued jobs did not execute; expired `RUNNING` worker leases reclaimed cleanly and completed; recurring interval schedules executed deterministically per slot; cross-tenant job inspection and cancellation returned `404 Not Found` under `FORCE RLS`.
