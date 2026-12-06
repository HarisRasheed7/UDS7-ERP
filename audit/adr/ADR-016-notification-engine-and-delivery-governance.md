# ADR-016: Notification Engine, Permission-Aware Filtering, Deduplication & Delivery Tracking

* **Status:** Approved by Specification (`docs/PHASES.md` Phase 18, `docs/16-NOTIFICATIONS.md`, `docs/13-DATA-MODEL.md` Sec 82, `docs/14-API-SPECIFICATION.md` Sec 82, `docs/modules/23-MODULES-SPECIFICATION.md` Sec 45 & 70, `docs/26-USER-ROLES-PERMISSIONS-SPECIFICATION.md` Sec 80, 146, 195 & 230, `docs/PRD/Master_ERP_Web_Platform_PRD_100plus_pages.md`)
* **Date:** December 2026
* **Phase:** Phase 18 — Notification Engine

## Context
The ERP platform emits critical operational and governance events (workflow approvals, escalations, security alerts, document changes, configuration shifts). Users require a reliable Notification Center, real-time unread counts, customizable templates and preferences, optional external channels (`EMAIL`, `PUSH`, `SMS`, `WEBHOOK`), retry/dead-letter visibility, and strict deduplication—while ensuring notifications **never** grant permissions, leak sensitive financial/PII data over external channels, or notify users who lack authorization for the referenced tenant record.

## Options Considered
* **Option A: Governed Centralized Notification Module (`server/src/modules/notifications/`)** backed by PostgreSQL migration `0012` with `FORCE ROW LEVEL SECURITY`, recipient authorization checks prior to insertion, deterministic cooldown deduplication keys, versioned HTML-escaped templates, preference + mandatory-policy merging, pluggable channel adapters, and row-locked retry/dead-letter tracking integrated with `TenantOutboxRunner`.
* **Option B: Direct inline `sendEmail` / UI toasts inside individual business modules.** Rejected cleanly by `docs/PHASES.md` Phase 18 and `docs/16-NOTIFICATIONS.md` Sec. 1–4 because it duplicates template logic, leaks cross-tenant or unauthorized record content, blocks HTTP transactions on external SMTP latency, and provides zero retry or audit traceability.

## Decision
**Adopt Option A:**
1. **Authorization-First & Non-Privilege Links (`docs/16` Sec 3, 16, 28, 60 & 138):**
   * Before generating a `notification_recipients` row, recipient resolution evaluates tenant membership (`organization_memberships.status = 'ACTIVE'`), caller/recipient RBAC permission (`required_permission`), and company/branch hierarchy scope (`evaluateAuthorization`). Unauthorized users are excluded automatically.
   * Action links point exclusively to authenticated application routes (`action_url`); no notification embeds privilege-granting tokens, and opening/acting on a destination screen re-validates permissions server-side.
   * Notifications classified with `sensitivity_level = 'HIGH'` emit a masked `safe_external_summary` to external channels (`EMAIL`/`PUSH`/`SMS`), keeping sensitive values behind authenticated in-app views.
2. **Versioned Safe Templates & Mandatory Compliance Policies (`docs/16` Sec 27, 33–41):**
   * Templates support HTML-escaped `{{variable}}` interpolation without code execution (`eval` forbidden) and persist template version snapshots alongside generated notifications.
   * User preferences (`notification_preferences` per category/channel + quiet hours + digest mode) are respected for normal notifications, whereas `is_mandatory = TRUE` security/compliance policies override user opt-outs cleanly.
3. **Deduplication, Cooldown Windows & Outbox Transactionality (`docs/16` Sec 44–49):**
   * `notifications` and `notification_recipients` enforce partial unique `dedup_key` constraints (`organization_id + event/rule + entity + recipient + cooldown_bucket`) so repeated triggers and worker retries never spam duplicate alerts.
   * `processOutboxDomainEvents` bridges PostgreSQL `domain_outbox_events` (`TenantOutboxRunner`) through declarative `notification_rules` inside tenant-isolated RLS transactions.
4. **Channel Abstraction, Configurable Support & Retry / Dead-Letter Visibility (`docs/16` Sec 21, 26, 30–31, 50–52, 88–89):**
   * `IN_APP` is always enabled (`DELIVERED`). External channels (`EMAIL`, `PUSH`, `SMS`, `WEBHOOK`) execute **only when a configured provider adapter is present**; otherwise delivery rows record `SKIPPED_UNCONFIGURED` cleanly without impacting core workflows.
   * Transient delivery failures increment `attempt_count`, schedule exponential backoff (`next_retry_at`), and transition to `DEAD_LETTER` once attempts exceed `max_attempts` or on permanent failure classification—exposing failure diagnostics and manual retry controls via `/notifications/deliveries/failures`.

## Consequences
* Every module event (starting with Phase 17 workflows and auth security events) delivers traceable, deduplicated, permission-safe alerts into the AppShell Notification Bell (`/notifications`) and optional configured email/webhook transports.
* Cross-tenant notification leaks, unauthorized content exposure, and duplicate-alert storms on retries are blocked fail-closed at domain, service, and PostgreSQL RLS layers.
